import { NextResponse } from 'next/server'
import { INSIGHT_DISCLAIMER, insightResponseSchema } from '@/lib/insight-schema'
import {
  generateInsightText,
  InsightError,
  isInsightConfigured,
} from '@/lib/server/insight'
import {
  claimGeneration,
  completeGeneration,
  failGeneration,
  InsightStoreError,
  lastInsightStoreKind,
  peekInsight,
  readInsight,
  utcDay,
  type StoredInsight,
} from '@/lib/server/insight-store'
import { createRateLimiter, getClientIp } from '@/lib/server/rate-limit'

export const dynamic = 'force-dynamic'

/**
 * Cost controls for the one route that spends OpenAI credits:
 *
 * 1. One insight per UTC day for the whole site. An instance may only call
 *    OpenAI after winning a conditional write in the shared store, and the
 *    store also counts the day's attempts (see insight-store.ts). This is the
 *    real bound: at most MAX_ATTEMPTS_PER_DAY calls per day, one when the
 *    first succeeds.
 * 2. The store fails closed: if it cannot be read or written, the route
 *    answers 503 and does not generate.
 * 3. Concurrent requests on one instance share a single attempt.
 * 4. A per-IP limiter in front of everything that reaches the store or
 *    OpenAI. It is per instance and in memory (see rate-limit.ts), so it is a
 *    speed bump, not a limit on cost. An insight this instance already holds
 *    is served before the limiter: that costs nothing, and people behind one
 *    shared address should not be locked out of a cached answer.
 */
const limiter = createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 })

type Outcome =
  | { kind: 'ok'; stored: StoredInsight }
  | { kind: 'busy' }
  | { kind: 'exhausted' }
  | { kind: 'failed'; error: unknown }

let inFlight: Promise<Outcome> | null = null

function json(body: unknown, status: number, headers: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Insight-Store': lastInsightStoreKind(),
      ...headers,
    },
  })
}

function tooManyRequests(retryAfterSeconds: number) {
  return json({ error: 'Too many requests. Please try again later.' }, 429, {
    'Retry-After': String(retryAfterSeconds),
  })
}

function storeUnavailable() {
  return json(
    { error: 'AI insight is unavailable right now. Please try again later.' },
    503,
    { 'Retry-After': '60' }
  )
}

/**
 * Builds the response for an insight, or returns null when the record does not
 * have the expected shape. A malformed stored record is treated as missing
 * rather than answered with a 500.
 */
function insightResponse(stored: StoredInsight, cached: boolean) {
  const body = insightResponseSchema.safeParse({
    insight: stored.insight,
    generatedAt: stored.generatedAt,
    cached,
    disclaimer: INSIGHT_DISCLAIMER,
  })
  return body.success ? json(body.data, 200) : null
}

function invalidInsight() {
  return json({ error: 'Failed to generate AI insight' }, 502)
}

/** Claims the day and, only if the claim is won, calls OpenAI once. */
async function attempt(date: string): Promise<Outcome> {
  const claim = await claimGeneration(date)
  if (claim.status !== 'claimed') return { kind: claim.status }

  let insight: string
  try {
    insight = await generateInsightText()
  } catch (error) {
    await failGeneration(claim)
    return { kind: 'failed', error }
  }

  const stored: StoredInsight = {
    date,
    insight,
    generatedAt: new Date().toISOString(),
  }
  await completeGeneration(claim, stored)
  return { kind: 'ok', stored }
}

/** Returns today's insight if one has been generated. Never calls OpenAI. */
export async function GET(request: Request) {
  const today = utcDay()
  const held = peekInsight(today)
  const fromMemory = held && insightResponse(held, true)
  if (fromMemory) return fromMemory

  const rate = limiter.check(getClientIp(request))
  if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds)

  try {
    const stored = await readInsight(today)
    const found = stored && insightResponse(stored, true)
    return found || json({ insight: null }, 404)
  } catch {
    return storeUnavailable()
  }
}

/** Returns today's insight, generating it on the first request of the day. */
export async function POST(request: Request) {
  const today = utcDay()
  const held = peekInsight(today)
  const fromMemory = held && insightResponse(held, true)
  if (fromMemory) return fromMemory

  const rate = limiter.check(getClientIp(request))
  if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds)

  try {
    const stored = await readInsight(today)
    const found = stored && insightResponse(stored, true)
    if (found) return found

    if (!isInsightConfigured()) {
      return json({ error: 'AI insights are not configured on this server' }, 503)
    }

    inFlight ??= attempt(today).finally(() => {
      inFlight = null
    })
    const outcome = await inFlight

    switch (outcome.kind) {
      case 'ok':
        return insightResponse(outcome.stored, false) ?? invalidInsight()
      case 'busy':
        return json(
          { error: "Today's insight is being generated. Try again in a moment." },
          503,
          { 'Retry-After': '15' }
        )
      case 'exhausted':
        return json(
          { error: 'AI insight is unavailable today. Please try again tomorrow.' },
          503,
          { 'Retry-After': '3600' }
        )
      case 'failed': {
        const { error } = outcome
        console.error(
          'Error generating AI insight:',
          error instanceof Error ? error.message : 'unknown error'
        )
        const timedOut = error instanceof InsightError && error.kind === 'timeout'
        return json(
          {
            error: timedOut
              ? 'The AI service took too long to answer. Please try again later.'
              : 'Failed to generate AI insight',
          },
          timedOut ? 504 : 502
        )
      }
    }
  } catch (error) {
    if (error instanceof InsightStoreError) return storeUnavailable()
    console.error(
      'Error handling AI insight request:',
      error instanceof Error ? error.message : 'unknown error'
    )
    return json({ error: 'Failed to generate AI insight' }, 502)
  }
}

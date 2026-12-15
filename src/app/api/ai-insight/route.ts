import { NextResponse } from 'next/server'
import { generateInsightText, isInsightConfigured } from '@/lib/server/insight'
import {
  lastInsightStoreKind,
  readInsight,
  utcDay,
  writeInsight,
  type StoredInsight,
} from '@/lib/server/insight-store'
import { createRateLimiter, getClientIp } from '@/lib/server/rate-limit'

export const dynamic = 'force-dynamic'

/**
 * Cost controls for the one route that spends OpenAI credits:
 *
 * 1. One insight per UTC day, shared by every caller (see insight-store.ts).
 *    Once it exists, requests are answered from the store.
 * 2. Concurrent requests share a single in-flight generation.
 * 3. A per-instance cap on generation attempts per day, so repeated upstream
 *    failures cannot turn every request into an OpenAI call.
 * 4. A per-IP limiter. It is per instance and in memory (see rate-limit.ts),
 *    so it is a speed bump, not a global limit.
 */
const limiter = createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 })
const MAX_ATTEMPTS_PER_DAY = 3

let inFlight: Promise<StoredInsight> | null = null
let attempts = { date: '', count: 0 }

function tooManyRequests(retryAfterSeconds: number) {
  return NextResponse.json(
    { error: 'Too many requests. Please try again later.' },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } }
  )
}

function insightResponse(stored: StoredInsight, cached: boolean) {
  return NextResponse.json(
    { insight: stored.insight, generatedAt: stored.generatedAt, cached },
    {
      headers: {
        'Cache-Control': 'no-store',
        'X-Insight-Store': lastInsightStoreKind(),
      },
    }
  )
}

async function generateAndStore(date: string): Promise<StoredInsight> {
  const stored: StoredInsight = {
    date,
    insight: await generateInsightText(),
    generatedAt: new Date().toISOString(),
  }
  await writeInsight(stored)
  return stored
}

/** Returns today's insight if one has been generated. Never calls OpenAI. */
export async function GET(request: Request) {
  const rate = limiter.check(getClientIp(request))
  if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds)

  const stored = await readInsight(utcDay())
  if (stored) return insightResponse(stored, true)
  return NextResponse.json(
    { insight: null },
    {
      status: 404,
      headers: {
        'Cache-Control': 'no-store',
        'X-Insight-Store': lastInsightStoreKind(),
      },
    }
  )
}

/** Returns today's insight, generating it on the first request of the day. */
export async function POST(request: Request) {
  const rate = limiter.check(getClientIp(request))
  if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds)

  const today = utcDay()
  try {
    const stored = await readInsight(today)
    if (stored) return insightResponse(stored, true)

    if (!isInsightConfigured()) {
      return NextResponse.json(
        { error: 'AI insights are not configured on this server' },
        { status: 503 }
      )
    }

    if (!inFlight) {
      if (attempts.date !== today) attempts = { date: today, count: 0 }
      if (attempts.count >= MAX_ATTEMPTS_PER_DAY) {
        return NextResponse.json(
          { error: 'AI insight is unavailable right now. Please try again later.' },
          { status: 503, headers: { 'Retry-After': '3600' } }
        )
      }
      attempts.count += 1
      inFlight = generateAndStore(today).finally(() => {
        inFlight = null
      })
    }

    return insightResponse(await inFlight, false)
  } catch (error) {
    console.error(
      'Error generating AI insight:',
      error instanceof Error ? error.message : 'unknown error'
    )
    return NextResponse.json(
      { error: 'Failed to generate AI insight' },
      { status: 502 }
    )
  }
}

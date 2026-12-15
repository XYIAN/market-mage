import 'server-only'
import { randomUUID } from 'node:crypto'

/**
 * Stores the one AI insight generated per UTC day, and decides who may
 * generate it.
 *
 * On Netlify both live in Netlify Blobs, shared by every function instance:
 *
 * - `<day>`            the insight itself
 * - `<day>.attempt-N`  one record per generation attempt (N = 1..3)
 *
 * An instance may call OpenAI only after it has created the next attempt
 * record with a create-only write AND read its own record back
 * (`claimGeneration`). The record carries a random nonce; only the instance
 * that finds its own nonce in the store generates. The write's own result is
 * not trusted: the client library reports a refused conditional write (403,
 * 400, 409...) as a success. So the number of OpenAI calls per day is bounded
 * by MAX_ATTEMPTS_PER_DAY for the whole site, not per instance, and a store
 * that accepts reads but refuses writes leads to no calls at all.
 *
 * The store fails closed. If a read or write errors or takes longer than
 * STORE_TIMEOUT_MS, the functions here throw InsightStoreError and the route
 * answers 503 without generating: when the store cannot be asked, nobody knows
 * whether today's insight exists, and assuming "no" is what would let every
 * new instance call OpenAI again.
 *
 * Without a Blobs environment the store is unavailable and nothing is
 * generated, unless INSIGHT_STORE=memory is set. That opt-in is for local
 * development (`next dev`, `next start`): one long-lived process whose memory
 * then plays the store. It must not be set on serverless hosting, where every
 * instance would have its own memory.
 *
 * Every read asks for strong consistency, so a decision is never made on a
 * stale copy. Where strong reads are not possible the read fails, and with it
 * the request (503).
 *
 * @netlify/blobs is pinned to 10.0.11 in package.json: with 11.1.13 every
 * store call hung inside this site's Netlify function (issue #26).
 */

export interface StoredInsight {
  /** UTC day, YYYY-MM-DD. */
  date: string
  insight: string
  generatedAt: string
}

export type InsightStoreKind = 'blobs' | 'memory' | 'unavailable'

/** Generation attempts (OpenAI calls) allowed per UTC day, site-wide. */
export const MAX_ATTEMPTS_PER_DAY = 3
/**
 * A claim older than this is treated as abandoned (the instance crashed or
 * timed out) and may be taken over. Longer than one generation can take.
 */
export const CLAIM_TTL_MS = 90 * 1000

const STORE_NAME = 'ai-insight'
/** A store call that takes longer than this counts as a failure. */
const STORE_TIMEOUT_MS = 2000
/** After a failure the store is not asked again for this long. */
const STORE_RETRY_AFTER_MS = 30 * 1000

/** The store could not be read or written. Callers must not generate. */
export class InsightStoreError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InsightStoreError'
  }
}

interface AttemptRecord {
  date: string
  attempt: number
  status: 'generating' | 'failed' | 'done'
  claimedAt: string
  /** Random value written by the claiming instance, used to recognise its own record. */
  nonce: string
}

export type Claim =
  /** This caller may generate. Pass the claim back when it finishes. */
  | { status: 'claimed'; date: string; attempt: number; nonce: string }
  /** Another instance holds a live claim, or the result is not visible yet. */
  | { status: 'busy' }
  /** The day's attempts are used up. */
  | { status: 'exhausted' }

interface Backend {
  kind: 'blobs' | 'memory'
  /** The stored value, or null when the key does not exist. */
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  /**
   * Asks the store to create the key only if it does not exist. The result
   * says nothing reliable about whether the value was written: callers must
   * read the key back.
   */
  setIfNew(key: string, value: unknown): Promise<void>
}

function createMemoryBackend(): Backend {
  const entries = new Map<string, unknown>()
  const write = (key: string, value: unknown) => {
    // Days are few and small; keep the map from growing without limit anyway.
    if (entries.size > 50) entries.clear()
    entries.set(key, value)
  }
  return {
    kind: 'memory',
    async get(key) {
      return entries.get(key) ?? null
    },
    async set(key, value) {
      write(key, value)
    },
    async setIfNew(key, value) {
      if (!entries.has(key)) write(key, value)
    },
  }
}

/** The part of the @netlify/blobs store this module uses. */
interface BlobStore {
  get(
    key: string,
    options: { type: 'json'; consistency: 'strong' }
  ): Promise<unknown>
  set(
    key: string,
    value: string,
    options?: { onlyIfNew: true }
  ): Promise<{ modified: boolean }>
}

function createBlobsBackend(store: BlobStore): Backend {
  return {
    kind: 'blobs',
    async get(key) {
      // Strong consistency: never decide on a stale copy. Throws where the
      // environment cannot do strong reads, which fails the request closed.
      return (
        (await store.get(key, { type: 'json', consistency: 'strong' })) ?? null
      )
    },
    async set(key, value) {
      await store.set(key, JSON.stringify(value))
    },
    async setIfNew(key, value) {
      // `set`, not `setJSON`: in @netlify/blobs 10.0.11 `setJSON` drops the
      // condition and writes unconditionally. The returned `modified` flag is
      // deliberately ignored: the library sets it to true for every status
      // except 412, including a refused write.
      await store.set(key, JSON.stringify(value), { onlyIfNew: true })
    },
  }
}

let backend: Backend | null = null
let unavailableUntil = 0
let lastKind: InsightStoreKind = 'memory'
/** Today's insight once this process has seen it. Never a substitute for a failed read. */
let known: StoredInsight | null = null

/** Local development opt-in: use this process's memory as the store. */
function memoryStoreOptedIn(): boolean {
  return process.env.INSIGHT_STORE?.trim().toLowerCase() === 'memory'
}

/** Attempts this instance has started today, whatever the store says. */
let localAttempts = { date: '', count: 0 }

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timed out after ${ms} ms`)),
      ms
    )
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function unavailable(reason: string): InsightStoreError {
  unavailableUntil = Date.now() + STORE_RETRY_AFTER_MS
  lastKind = 'unavailable'
  console.warn('Insight store unavailable:', reason)
  return new InsightStoreError(`Insight store unavailable: ${reason}`)
}

async function getBackend(): Promise<Backend> {
  if (backend) return backend
  try {
    const { getStore } = await import('@netlify/blobs')
    backend = createBlobsBackend(getStore(STORE_NAME) as unknown as BlobStore)
  } catch (error) {
    const name = error instanceof Error ? error.name : 'Error'
    if (name !== 'MissingBlobsEnvironmentError') throw error
    if (!memoryStoreOptedIn()) {
      throw new Error(
        'no Netlify Blobs environment (set INSIGHT_STORE=memory for local development)'
      )
    }
    backend = createMemoryBackend()
  }
  return backend
}

/** Runs one store operation. Throws InsightStoreError on any failure or timeout. */
async function run<T>(
  operation: (backend: Backend) => Promise<T>,
  options: { evenAfterFailure?: boolean } = {}
): Promise<T> {
  // After a failure the store is left alone for a while, except for the one
  // write that must not be skipped: saving a result that was already paid for.
  if (!options.evenAfterFailure && Date.now() < unavailableUntil) {
    lastKind = 'unavailable'
    throw new InsightStoreError('Insight store unavailable: recent failure')
  }
  try {
    const value = await withTimeout(
      (async () => {
        const active = await getBackend()
        const out = await operation(active)
        lastKind = active.kind
        return out
      })(),
      STORE_TIMEOUT_MS
    )
    return value
  } catch (error) {
    throw unavailable(error instanceof Error ? error.message : 'unknown error')
  }
}

export function utcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** Which backend answered the most recent store call. */
export function lastInsightStoreKind(): InsightStoreKind {
  return lastKind
}

function isStoredInsight(value: unknown): value is StoredInsight {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.date === 'string' &&
    typeof v.insight === 'string' &&
    v.insight.length > 0 &&
    typeof v.generatedAt === 'string' &&
    v.generatedAt.length > 0
  )
}

function isAttemptRecord(value: unknown): value is AttemptRecord {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.date === 'string' &&
    typeof v.attempt === 'number' &&
    (v.status === 'generating' || v.status === 'failed' || v.status === 'done') &&
    typeof v.claimedAt === 'string' &&
    typeof v.nonce === 'string'
  )
}

const attemptKey = (date: string, attempt: number) => `${date}.attempt-${attempt}`

/** The day's insight if this process already holds it. Never asks the store. */
export function peekInsight(date: string): StoredInsight | null {
  return known?.date === date ? known : null
}

/**
 * Returns the day's insight, or null when the store positively has none.
 * Throws InsightStoreError when the store cannot be read.
 */
export async function readInsight(date: string): Promise<StoredInsight | null> {
  const local = peekInsight(date)
  if (local) return local

  const value = await run((store) => store.get(date))
  if (isStoredInsight(value) && value.date === date) {
    known = value
    return known
  }
  return null
}

/**
 * Tries to become the one generator for the day. Only a `claimed` result
 * allows an OpenAI call. Throws InsightStoreError when the store cannot be
 * asked, in which case the caller must not generate.
 *
 * Attempts are taken in order. The next one opens only when the one before
 * it failed, or was abandoned (still "generating" after CLAIM_TTL_MS, for
 * example because the instance crashed or could not store its result).
 *
 * A claim counts only when this instance reads its own nonce back from the
 * store. Whatever the write call reported, a record that is missing or
 * carries another nonce means: do not generate.
 */
export async function claimGeneration(
  date: string,
  now: Date = new Date()
): Promise<Claim> {
  // Belt and braces: one instance never starts more than the day's allowance,
  // even if the store were to tell it otherwise.
  if (localAttempts.date !== date) localAttempts = { date, count: 0 }
  if (localAttempts.count >= MAX_ATTEMPTS_PER_DAY) return { status: 'exhausted' }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_DAY; attempt += 1) {
    const key = attemptKey(date, attempt)
    const existing = await run((store) => store.get(key))

    if (existing === null) {
      const nonce = randomUUID()
      const record: AttemptRecord = {
        date,
        attempt,
        status: 'generating',
        claimedAt: now.toISOString(),
        nonce,
      }
      await run((store) => store.setIfNew(key, record))
      const stored = await run((store) => store.get(key))
      // Nothing there: the store refused the write without saying so.
      if (stored === null) throw unavailable('the claim was not stored')
      // Someone else's record: they hold the claim.
      if (!isAttemptRecord(stored) || stored.nonce !== nonce) {
        return { status: 'busy' }
      }
      localAttempts.count += 1
      return { status: 'claimed', date, attempt, nonce }
    }

    // A record this code cannot read is treated as a live claim: never
    // generate on the strength of data that is not understood.
    if (!isAttemptRecord(existing)) return { status: 'busy' }
    // Done, but the insight is not visible to this instance yet.
    if (existing.status === 'done') return { status: 'busy' }
    if (existing.status === 'generating') {
      const age = now.getTime() - Date.parse(existing.claimedAt)
      if (!(age > CLAIM_TTL_MS)) return { status: 'busy' }
    }
    // Failed or abandoned: look at the next attempt.
  }
  return { status: 'exhausted' }
}

type HeldClaim = Extract<Claim, { status: 'claimed' }>

function finishedRecord(claim: HeldClaim, status: 'failed' | 'done'): AttemptRecord {
  return {
    date: claim.date,
    attempt: claim.attempt,
    status,
    claimedAt: new Date().toISOString(),
    nonce: claim.nonce,
  }
}

/**
 * Saves the generated insight and marks the attempt done. Never throws: the
 * OpenAI call has already been paid for, so this instance serves the text
 * from memory even if the store write fails. Returns whether it was stored.
 */
export async function completeGeneration(
  claim: HeldClaim,
  value: StoredInsight
): Promise<boolean> {
  known = value
  try {
    // Tried even if the store was marked unavailable while generating: the
    // result is paid for and must not be dropped without an attempt.
    await run((store) => store.set(value.date, value), { evenAfterFailure: true })
    await run(
      (store) =>
        store.set(attemptKey(claim.date, claim.attempt), finishedRecord(claim, 'done')),
      { evenAfterFailure: true }
    )
    return true
  } catch {
    // The attempt stays "generating" and counts as abandoned after
    // CLAIM_TTL_MS; other instances may then use the remaining attempts.
    return false
  }
}

/** Marks a failed attempt so the next request may retry at once. Never throws. */
export async function failGeneration(claim: HeldClaim): Promise<void> {
  try {
    await run((store) =>
      store.set(attemptKey(claim.date, claim.attempt), finishedRecord(claim, 'failed'))
    )
  } catch {
    // The attempt counts as abandoned after CLAIM_TTL_MS.
  }
}

/** Test hook: forgets everything held in this process. */
export function resetInsightStore(): void {
  backend = null
  localAttempts = { date: '', count: 0 }
  unavailableUntil = 0
  lastKind = 'memory'
  known = null
}

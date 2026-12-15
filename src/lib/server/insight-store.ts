import 'server-only'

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
 * record with a create-only write (`claimGeneration`). The store refuses the
 * write when another instance created the record first, so the number of
 * OpenAI calls per day is bounded by MAX_ATTEMPTS_PER_DAY for the whole site,
 * not per instance. Only create-only writes and plain reads are needed; a
 * record is later updated only by the instance that created it.
 *
 * The store fails closed. If a read or write errors or takes longer than
 * STORE_TIMEOUT_MS, the functions here throw InsightStoreError and the route
 * answers 503 without generating: when the store cannot be asked, nobody knows
 * whether today's insight exists, and assuming "no" is what would let every
 * new instance call OpenAI again.
 *
 * Memory is used only where there is no Blobs environment at all and the
 * process is long-lived (local dev, `next start`). There the same rules apply
 * within the one process.
 *
 * Reads use the store's default (eventual) consistency: another instance may
 * not see a new insight for up to a minute. That delays the cached answer but
 * cannot cause a second generation, because claims are conditional writes.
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
}

export type Claim =
  /** This caller may generate. Pass the claim back when it finishes. */
  | { status: 'claimed'; date: string; attempt: number }
  /** Another instance holds a live claim, or the result is not visible yet. */
  | { status: 'busy' }
  /** The day's attempts are used up. */
  | { status: 'exhausted' }

interface Backend {
  kind: 'blobs' | 'memory'
  /** The stored value, or null when the key does not exist. */
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  /** Creates the key. False when it already exists (nothing is written). */
  setIfNew(key: string, value: unknown): Promise<boolean>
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
      if (entries.has(key)) return false
      write(key, value)
      return true
    },
  }
}

/** The part of the @netlify/blobs store this module uses. */
interface BlobStore {
  get(key: string, options: { type: 'json' }): Promise<unknown>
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
      return (await store.get(key, { type: 'json' })) ?? null
    },
    async set(key, value) {
      await store.set(key, JSON.stringify(value))
    },
    async setIfNew(key, value) {
      // `set`, not `setJSON`: in @netlify/blobs 10.0.11 `setJSON` drops the
      // condition and writes unconditionally.
      const result = await store.set(key, JSON.stringify(value), {
        onlyIfNew: true,
      })
      return result.modified
    },
  }
}

let backend: Backend | null = null
let unavailableUntil = 0
let lastKind: InsightStoreKind = 'memory'
/** Today's insight once this process has seen it. Never a substitute for a failed read. */
let known: StoredInsight | null = null

/**
 * True on hosts where each request may land on a fresh, short-lived instance.
 * There, memory is not a shared store, so it must not stand in for one.
 */
function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.NETLIFY_FUNCTIONS_TOKEN || process.env.AWS_LAMBDA_FUNCTION_NAME
  )
}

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
    if (isServerlessRuntime()) {
      throw new Error('no Blobs environment on a serverless host')
    }
    // Local dev, `next start`: one long-lived process, memory is the store.
    backend = createMemoryBackend()
  }
  return backend
}

/** Runs one store operation. Throws InsightStoreError on any failure or timeout. */
async function run<T>(operation: (backend: Backend) => Promise<T>): Promise<T> {
  if (Date.now() < unavailableUntil) {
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
    typeof v.claimedAt === 'string'
  )
}

const attemptKey = (date: string, attempt: number) => `${date}.attempt-${attempt}`

/**
 * Returns the day's insight, or null when the store positively has none.
 * Throws InsightStoreError when the store cannot be read.
 */
export async function readInsight(date: string): Promise<StoredInsight | null> {
  if (known?.date === date) return known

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
 */
export async function claimGeneration(
  date: string,
  now: Date = new Date()
): Promise<Claim> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_DAY; attempt += 1) {
    const key = attemptKey(date, attempt)
    const existing = await run((store) => store.get(key))

    if (existing === null) {
      const record: AttemptRecord = {
        date,
        attempt,
        status: 'generating',
        claimedAt: now.toISOString(),
      }
      const created = await run((store) => store.setIfNew(key, record))
      return created ? { status: 'claimed', date, attempt } : { status: 'busy' }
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
    await run((store) => store.set(value.date, value))
    await run((store) =>
      store.set(attemptKey(claim.date, claim.attempt), finishedRecord(claim, 'done'))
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
  unavailableUntil = 0
  lastKind = 'memory'
  known = null
}

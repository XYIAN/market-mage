/**
 * Stores the one AI insight generated per UTC day.
 *
 * On Netlify the insight is kept in Netlify Blobs, so every function instance
 * (and every cold start) sees the same value and only the first request of the
 * day reaches OpenAI. Reads use the store's default (eventual) consistency, so
 * another instance may not see a new insight for up to a minute. Anywhere
 * Blobs is not available (local dev, `next start`, other hosts), or when a
 * store call fails or takes too long, it falls back to memory in the current
 * process, which is only as durable as that process.
 *
 * @netlify/blobs is pinned to 10.0.11 in package.json: with 11.1.13 every
 * store call hung inside this site's Netlify function (see the dependabot
 * ignore rule and the issue linked there).
 */

export interface StoredInsight {
  /** UTC day, YYYY-MM-DD. */
  date: string
  insight: string
  generatedAt: string
}

export type InsightStoreKind = 'blobs' | 'memory'

const STORE_NAME = 'ai-insight'

/** A store call that takes longer than this is abandoned and memory is used. */
const BLOBS_TIMEOUT_MS = 2000
/** After a failed or slow call, Blobs is skipped for this long. */
const BLOBS_RETRY_AFTER_MS = 5 * 60 * 1000

const memory = new Map<string, StoredInsight>()
/** Blobs is skipped until this time (Infinity: not available in this process). */
let blobsDisabledUntil = 0
let lastKind: InsightStoreKind = 'memory'

export function utcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** Which backend answered the most recent read or write. */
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
    typeof v.generatedAt === 'string'
  )
}

interface BlobStore {
  get(key: string, options: { type: 'json' }): Promise<unknown>
  setJSON(key: string, value: unknown): Promise<unknown>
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

/**
 * Runs one Blobs operation. It never throws and never waits longer than
 * BLOBS_TIMEOUT_MS: a slow or broken store must not take the route down.
 */
async function withBlobs<T>(
  action: (store: BlobStore) => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false }> {
  if (Date.now() < blobsDisabledUntil) return { ok: false }
  try {
    const value = await withTimeout(
      (async () => {
        const { getStore } = await import('@netlify/blobs')
        return action(getStore(STORE_NAME))
      })(),
      BLOBS_TIMEOUT_MS
    )
    return { ok: true, value }
  } catch (error) {
    const name = error instanceof Error ? error.name : 'Error'
    if (name === 'MissingBlobsEnvironmentError') {
      // Not on Netlify (local dev, `next start`, other hosts): memory only.
      blobsDisabledUntil = Number.POSITIVE_INFINITY
    } else {
      // Slow or failing store: use memory now and try Blobs again later.
      blobsDisabledUntil = Date.now() + BLOBS_RETRY_AFTER_MS
      console.warn(
        'Netlify Blobs unavailable, using the in-memory insight store:',
        name,
        error instanceof Error ? error.message : ''
      )
    }
    return { ok: false }
  }
}

export async function readInsight(date: string): Promise<StoredInsight | null> {
  const fromMemory = memory.get(date)
  if (fromMemory) return fromMemory

  const result = await withBlobs((store) => store.get(date, { type: 'json' }))
  if (result.ok) {
    lastKind = 'blobs'
    if (isStoredInsight(result.value) && result.value.date === date) {
      memory.set(date, result.value)
      return result.value
    }
    return null
  }
  lastKind = 'memory'
  return null
}

export async function writeInsight(value: StoredInsight): Promise<void> {
  // Keep only the current day in memory.
  memory.clear()
  memory.set(value.date, value)
  const result = await withBlobs((store) => store.setJSON(value.date, value))
  lastKind = result.ok ? 'blobs' : 'memory'
}

/** Test hook: forgets everything held in this process. */
export function resetInsightStore(): void {
  memory.clear()
  blobsDisabledUntil = 0
  lastKind = 'memory'
}

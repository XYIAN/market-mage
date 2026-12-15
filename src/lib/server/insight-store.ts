/**
 * Stores the one AI insight generated per UTC day.
 *
 * On Netlify the insight is kept in Netlify Blobs, so every function instance
 * (and every cold start) sees the same value and only the first request of the
 * day reaches OpenAI. Anywhere Blobs is not available (local dev, `next start`,
 * other hosts) it falls back to memory in the current process, which is only
 * as durable as that process.
 */

export interface StoredInsight {
  /** UTC day, YYYY-MM-DD. */
  date: string
  insight: string
  generatedAt: string
}

export type InsightStoreKind = 'blobs' | 'memory'

const STORE_NAME = 'ai-insight'

const memory = new Map<string, StoredInsight>()
let blobsUnavailable = false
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

async function withBlobs<T>(
  action: (store: {
    get(key: string, options: { type: 'json' }): Promise<unknown>
    setJSON(key: string, value: unknown): Promise<unknown>
  }) => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false }> {
  if (blobsUnavailable) return { ok: false }
  try {
    const { getStore } = await import('@netlify/blobs')
    const store = getStore({ name: STORE_NAME, consistency: 'strong' })
    return { ok: true, value: await action(store) }
  } catch (error) {
    // Not on Netlify (or Blobs is not configured): use memory from now on.
    // Any other failure only skips Blobs for this call.
    if (
      error instanceof Error &&
      error.name === 'MissingBlobsEnvironmentError'
    ) {
      blobsUnavailable = true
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
  blobsUnavailable = false
  lastKind = 'memory'
}

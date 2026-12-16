import 'server-only'
import { z } from 'zod'
import type { StockData } from '@/types'
import { getProviderKey } from './env'

const REQUEST_TIMEOUT_MS = 8000
const QUOTE_TTL_MS = 2 * 60 * 1000
/** How long "the provider does not know this symbol" is remembered. */
const UNKNOWN_TTL_MS = 5 * 60 * 1000
/** How long a failed lookup is remembered before it is tried again. */
const FAILURE_TTL_MS = 2 * 60 * 1000
/** Pause for a provider that answered 429 without a usable Retry-After. */
const RATE_LIMIT_PAUSE_MS = 60 * 1000
const MAX_PAUSE_MS = 15 * 60 * 1000
/** Pause for a provider that rejected the key (401/403). */
const AUTH_PAUSE_MS = 10 * 60 * 1000
/** Upstream calls allowed per provider per minute from this instance. */
const UPSTREAM_CALLS_PER_MINUTE = 30
const MAX_CACHE_ENTRIES = 2000

/** The UI asks for at most 10 at a time (search results, watchlist batches). */
export const MAX_SYMBOLS = 10
const SYMBOL_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/

const COMPANY_NAMES: Record<string, string> = {
  AAPL: 'Apple Inc.',
  GOOGL: 'Alphabet Inc.',
  MSFT: 'Microsoft Corporation',
  AMZN: 'Amazon.com Inc.',
  TSLA: 'Tesla Inc.',
  META: 'Meta Platforms Inc.',
  NVDA: 'NVIDIA Corporation',
  NFLX: 'Netflix Inc.',
  AMD: 'Advanced Micro Devices',
  INTC: 'Intel Corporation',
  CRM: 'Salesforce Inc.',
  ORCL: 'Oracle Corporation',
  IBM: 'International Business Machines',
  CSCO: 'Cisco Systems Inc.',
  ADBE: 'Adobe Inc.',
  PYPL: 'PayPal Holdings Inc.',
  NKE: 'Nike Inc.',
  DIS: 'The Walt Disney Company',
  WMT: 'Walmart Inc.',
  JPM: 'JPMorgan Chase & Co.',
}

/**
 * Parses a comma-separated `symbols` query value. Returns null when the value
 * is missing, has too many entries or contains anything that is not a ticker.
 */
export function parseSymbols(raw: string | null): string[] | null {
  if (!raw) return null
  const symbols = [
    ...new Set(
      raw
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    ),
  ]
  if (symbols.length === 0 || symbols.length > MAX_SYMBOLS) return null
  if (!symbols.every((s) => SYMBOL_PATTERN.test(s))) return null
  return symbols.sort()
}

const finnhubQuoteSchema = z.object({
  c: z.number(),
  pc: z.number(),
  v: z.number().optional(),
})

const polygonPrevSchema = z.object({
  results: z
    .array(z.object({ c: z.number(), o: z.number(), v: z.number() }))
    .min(1),
})

function toStockData(
  symbol: string,
  price: number,
  previous: number,
  volume: number
): StockData {
  const change = price - previous
  return {
    symbol,
    name: COMPANY_NAMES[symbol] ?? symbol,
    price,
    change,
    changePercent: previous !== 0 ? (change / previous) * 100 : 0,
    volume,
    // Not available from the quote endpoints. price x volume is traded value,
    // not market capitalisation, so it is no longer passed off as one.
    marketCap: 0,
    lastUpdated: new Date().toISOString(),
  }
}

/** Maps a Finnhub `/quote` body. Finnhub answers unknown symbols with zeros. */
export function mapFinnhubQuote(symbol: string, body: unknown): StockData | null {
  const parsed = finnhubQuoteSchema.safeParse(body)
  if (!parsed.success || parsed.data.c <= 0) return null
  return toStockData(symbol, parsed.data.c, parsed.data.pc, parsed.data.v ?? 0)
}

/** Maps a Polygon `/v2/aggs/ticker/{symbol}/prev` body (previous day's bar). */
export function mapPolygonPrev(symbol: string, body: unknown): StockData | null {
  const parsed = polygonPrevSchema.safeParse(body)
  if (!parsed.success) return null
  const bar = parsed.data.results[0]
  if (bar.c <= 0) return null
  return toStockData(symbol, bar.c, bar.o, bar.v)
}

class UpstreamError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | undefined
  ) {
    super(`Upstream responded ${status}`)
    this.name = 'UpstreamError'
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined
}

async function fetchJson(url: string, headers: Record<string, string>) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: 'no-store',
  })
  if (!response.ok) {
    throw new UpstreamError(
      response.status,
      parseRetryAfter(response.headers.get('retry-after'))
    )
  }
  return response.json() as Promise<unknown>
}

async function fetchFinnhub(symbol: string, key: string) {
  const body = await fetchJson(
    `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}`,
    { 'X-Finnhub-Token': key }
  )
  return mapFinnhubQuote(symbol, body)
}

async function fetchPolygon(symbol: string, key: string) {
  const body = await fetchJson(
    `https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(symbol)}/prev?adjusted=true`,
    { Authorization: `Bearer ${key}` }
  )
  return mapPolygonPrev(symbol, body)
}

/**
 * Per-provider guard, per instance: a pause after 429 or a rejected key, and a
 * budget of calls per minute. Both stop a caller from burning the provider's
 * quota through this route.
 */
interface ProviderGuard {
  pausedUntil: number
  windowStart: number
  calls: number
}

const newGuard = (): ProviderGuard => ({ pausedUntil: 0, windowStart: 0, calls: 0 })
const guards = { finnhub: newGuard(), polygon: newGuard() }

function mayCall(guard: ProviderGuard, now: number): boolean {
  if (now < guard.pausedUntil) return false
  if (now - guard.windowStart >= 60 * 1000) {
    guard.windowStart = now
    guard.calls = 0
  }
  if (guard.calls >= UPSTREAM_CALLS_PER_MINUTE) return false
  guard.calls += 1
  return true
}

type Lookup =
  | { kind: 'quote'; quote: StockData }
  /** The provider answered and has no such symbol. */
  | { kind: 'unknown' }
  /** The call failed (network, timeout, error status). */
  | { kind: 'failed' }
  /** The provider was not asked (paused or over budget). */
  | { kind: 'skipped' }

async function lookup(
  guard: ProviderGuard,
  fetcher: () => Promise<StockData | null>
): Promise<Lookup> {
  const now = Date.now()
  if (!mayCall(guard, now)) return { kind: 'skipped' }
  try {
    const quote = await fetcher()
    return quote ? { kind: 'quote', quote } : { kind: 'unknown' }
  } catch (error) {
    if (error instanceof UpstreamError) {
      if (error.status === 429) {
        const pause = Math.min(
          Math.max(error.retryAfterMs ?? 0, RATE_LIMIT_PAUSE_MS),
          MAX_PAUSE_MS
        )
        guard.pausedUntil = Math.max(guard.pausedUntil, now + pause)
      } else if (error.status === 401 || error.status === 403) {
        guard.pausedUntil = Math.max(guard.pausedUntil, now + AUTH_PAUSE_MS)
      }
    }
    return { kind: 'failed' }
  }
}

const quoteCache = new Map<string, { quote: StockData; expiresAt: number }>()
/** Symbols that recently had no quote (unknown or failed): not asked again yet. */
const negativeCache = new Map<string, number>()

function boundedSet<V>(map: Map<string, V>, key: string, value: V) {
  if (map.size >= MAX_CACHE_ENTRIES && !map.has(key)) map.clear()
  map.set(key, value)
}

export interface QuotesResult {
  /** False when neither provider key is set: the caller should not expect data. */
  configured: boolean
  quotes: StockData[]
}

/**
 * Fetches quotes server-side and keeps upstream calls bounded:
 *
 * - A quote is cached per instance for two minutes.
 * - Finnhub is asked first. Polygon is asked only for symbols whose Finnhub
 *   call failed or was skipped (or when there is no Finnhub key). A symbol
 *   Finnhub does not know is not sent to Polygon as well.
 * - Unknown symbols are remembered for five minutes and failed lookups for
 *   two, so repeating a request does not repeat the upstream calls.
 * - Each provider has a per-minute call budget and is paused after a 429 or a
 *   rejected key.
 *
 * All of this is per instance (see rate-limit.ts for what that means on
 * serverless hosting).
 */
export async function getQuotes(symbols: string[]): Promise<QuotesResult> {
  const finnhubKey = getProviderKey('FINNHUB_API_KEY')
  const polygonKey = getProviderKey('POLYGON_API_KEY')
  if (!finnhubKey && !polygonKey) return { configured: false, quotes: [] }

  const now = Date.now()
  const found = new Map<string, StockData>()
  let pending: string[] = []
  for (const symbol of symbols) {
    const cached = quoteCache.get(symbol)
    if (cached && cached.expiresAt > now) found.set(symbol, cached.quote)
    else if ((negativeCache.get(symbol) ?? 0) > now) continue
    else pending.push(symbol)
  }

  const failed = new Set<string>()
  const ask = async (
    guard: ProviderGuard,
    fetcher: (symbol: string) => Promise<StockData | null>
  ) => {
    const asked = pending
    const results = await Promise.all(
      asked.map((symbol) => lookup(guard, () => fetcher(symbol)))
    )
    const next: string[] = []
    results.forEach((result, index) => {
      const symbol = asked[index]
      if (result.kind === 'quote') {
        found.set(symbol, result.quote)
        boundedSet(quoteCache, symbol, {
          quote: result.quote,
          expiresAt: now + QUOTE_TTL_MS,
        })
        failed.delete(symbol)
      } else if (result.kind === 'unknown') {
        boundedSet(negativeCache, symbol, now + UNKNOWN_TTL_MS)
        failed.delete(symbol)
      } else {
        if (result.kind === 'failed') failed.add(symbol)
        next.push(symbol)
      }
    })
    pending = next
  }

  if (finnhubKey && pending.length > 0) {
    await ask(guards.finnhub, (s) => fetchFinnhub(s, finnhubKey))
  }
  if (polygonKey && pending.length > 0) {
    await ask(guards.polygon, (s) => fetchPolygon(s, polygonKey))
  }
  for (const symbol of failed) {
    boundedSet(negativeCache, symbol, now + FAILURE_TTL_MS)
  }

  return {
    configured: true,
    quotes: symbols.flatMap((symbol) => {
      const quote = found.get(symbol)
      return quote ? [quote] : []
    }),
  }
}

/** Test hook: clears the per-instance caches and provider guards. */
export function clearQuoteCache(): void {
  quoteCache.clear()
  negativeCache.clear()
  guards.finnhub = newGuard()
  guards.polygon = newGuard()
}

import { z } from 'zod'
import type { StockData } from '@/types'
import { getProviderKey } from './env'

const REQUEST_TIMEOUT_MS = 8000
const QUOTE_TTL_MS = 2 * 60 * 1000

export const MAX_SYMBOLS = 25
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
    // Same approximation the client-side code used before this moved server-side.
    marketCap: price * volume,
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

async function fetchJson(url: string, headers: Record<string, string>) {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`Upstream responded ${response.status}`)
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

async function fetchAll(
  symbols: string[],
  fetcher: (symbol: string) => Promise<StockData | null>
): Promise<StockData[]> {
  const settled = await Promise.allSettled(symbols.map(fetcher))
  return settled.flatMap((result) =>
    result.status === 'fulfilled' && result.value ? [result.value] : []
  )
}

const quoteCache = new Map<string, { quote: StockData; expiresAt: number }>()

export interface QuotesResult {
  /** False when neither provider key is set: the caller should not expect data. */
  configured: boolean
  quotes: StockData[]
}

/**
 * Fetches quotes server-side: Finnhub first, Polygon for whatever Finnhub did
 * not return. Symbols are cached per instance for two minutes.
 */
export async function getQuotes(symbols: string[]): Promise<QuotesResult> {
  const finnhubKey = getProviderKey('FINNHUB_API_KEY')
  const polygonKey = getProviderKey('POLYGON_API_KEY')
  if (!finnhubKey && !polygonKey) return { configured: false, quotes: [] }

  const now = Date.now()
  const found = new Map<string, StockData>()
  let missing: string[] = []
  for (const symbol of symbols) {
    const cached = quoteCache.get(symbol)
    if (cached && cached.expiresAt > now) found.set(symbol, cached.quote)
    else missing.push(symbol)
  }

  const remember = (quotes: StockData[]) => {
    for (const quote of quotes) {
      found.set(quote.symbol, quote)
      quoteCache.set(quote.symbol, { quote, expiresAt: now + QUOTE_TTL_MS })
    }
    missing = missing.filter((symbol) => !found.has(symbol))
  }

  if (finnhubKey && missing.length > 0) {
    remember(await fetchAll(missing, (s) => fetchFinnhub(s, finnhubKey)))
  }
  if (polygonKey && missing.length > 0) {
    remember(await fetchAll(missing, (s) => fetchPolygon(s, polygonKey)))
  }

  return {
    configured: true,
    quotes: symbols.flatMap((symbol) => {
      const quote = found.get(symbol)
      return quote ? [quote] : []
    }),
  }
}

/** Test hook: clears the per-instance quote cache. */
export function clearQuoteCache(): void {
  quoteCache.clear()
}

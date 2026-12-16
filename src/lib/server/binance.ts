import 'server-only'

/**
 * 24-hour tickers from Binance.US, not api.binance.com: the global exchange
 * answers 451 to US hosts, Netlify functions included. Binance.US returns the
 * same ticker shape.
 *
 * Only a fixed list of USD pairs is requested, instead of every ticker on the
 * exchange (a ~1 MB body, and the heaviest request weight).
 *
 * A successful answer is kept in memory for CACHE_TTL_MS and concurrent
 * callers share one upstream request. The CDN cache (s-maxage on the route)
 * may key on the query string, so `?x=<random>` reaches the function; this
 * cache keeps such requests from reaching Binance.US more than once per
 * minute per function instance. Failures are not cached.
 */
export const BINANCE_SYMBOLS = [
  'BTCUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
  'ADAUSD',
  'DOGEUSD',
  'LTCUSD',
  'LINKUSD',
  'AVAXUSD',
  'DOTUSD',
] as const

const BINANCE_TICKER_URL = `https://api.binance.us/api/v3/ticker/24hr?symbols=${encodeURIComponent(
  JSON.stringify(BINANCE_SYMBOLS)
)}`

const REQUEST_TIMEOUT_MS = 8000
export const CACHE_TTL_MS = 60 * 1000

let cached: { data: unknown; expiresAt: number } | null = null
let inFlight: Promise<unknown> | null = null

async function fetchTickers(): Promise<unknown> {
  const response = await fetch(BINANCE_TICKER_URL, {
    headers: { 'User-Agent': 'Market-Mage/2.0.0' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: 'no-store',
  })
  if (!response.ok) {
    throw new Error(`Binance.US API error: ${response.status}`)
  }
  return response.json()
}

export async function getBinanceTickers(now = Date.now()): Promise<unknown> {
  if (cached && cached.expiresAt > now) return cached.data
  if (!inFlight) {
    inFlight = fetchTickers()
      .then((data) => {
        cached = { data, expiresAt: Date.now() + CACHE_TTL_MS }
        return data
      })
      .finally(() => {
        inFlight = null
      })
  }
  return inFlight
}

/** Tests only: forget the cached answer. */
export function resetBinanceCache(): void {
  cached = null
  inFlight = null
}

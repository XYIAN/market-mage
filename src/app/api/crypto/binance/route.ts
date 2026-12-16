import { NextResponse } from 'next/server'

/**
 * Binance.US, not api.binance.com: the global exchange answers 451 to US
 * hosts, Netlify functions included. Binance.US returns the same ticker shape.
 *
 * Only a fixed list of USD pairs is requested, instead of every ticker on the
 * exchange (a ~1 MB body, and the heaviest request weight).
 */
const BINANCE_SYMBOLS = [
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

export async function GET() {
  try {
    const response = await fetch(BINANCE_TICKER_URL, {
      headers: {
        'User-Agent': 'Market-Mage/2.0.0',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: 'no-store',
    })

    if (!response.ok) {
      throw new Error(`Binance.US API error: ${response.status}`)
    }

    const data = await response.json()
    return NextResponse.json(data, {
      // The URL has no query string, so a short shared cache is safe here.
      headers: {
        'Cache-Control':
          'public, max-age=0, s-maxage=60, stale-while-revalidate=120',
      },
    })
  } catch (error) {
    console.error(
      'Error fetching Binance.US data:',
      error instanceof Error ? error.message : 'unknown error'
    )
    return NextResponse.json(
      { error: 'Failed to fetch Binance data' },
      { status: 500 }
    )
  }
}

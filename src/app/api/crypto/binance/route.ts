import { NextResponse } from 'next/server'
import { getBinanceTickers } from '@/lib/server/binance'
import { createRateLimiter, getClientIp } from '@/lib/server/rate-limit'

export const dynamic = 'force-dynamic'

// Per instance only; see src/lib/server/rate-limit.ts for the limitation.
// The upstream call itself is also cached in memory (src/lib/server/binance.ts).
const limiter = createRateLimiter({ limit: 30, windowMs: 60 * 1000 })

export async function GET(request: Request) {
  const rate = limiter.check(getClientIp(request))
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'Too many requests' },
      {
        status: 429,
        headers: { 'Retry-After': String(rate.retryAfterSeconds) },
      }
    )
  }

  try {
    const data = await getBinanceTickers()
    return NextResponse.json(data, {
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

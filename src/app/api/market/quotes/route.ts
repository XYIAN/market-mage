import { NextResponse } from 'next/server'
import { getQuotes, parseSymbols, MAX_SYMBOLS } from '@/lib/server/quotes'
import { createRateLimiter, getClientIp } from '@/lib/server/rate-limit'

export const dynamic = 'force-dynamic'

// Per instance only; see src/lib/server/rate-limit.ts for the limitation.
const limiter = createRateLimiter({ limit: 60, windowMs: 60 * 1000 })

export async function GET(request: Request) {
  const rate = limiter.check(getClientIp(request))
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } }
    )
  }

  const symbols = parseSymbols(new URL(request.url).searchParams.get('symbols'))
  if (!symbols) {
    return NextResponse.json(
      { error: `Provide 1 to ${MAX_SYMBOLS} ticker symbols in "symbols"` },
      { status: 400 }
    )
  }

  try {
    const result = await getQuotes(symbols)
    return NextResponse.json(result, {
      headers: {
        // Lets the CDN absorb repeat requests for the same symbol list. An
        // empty answer is never cached: it may only mean a provider hiccup.
        'Cache-Control':
          result.configured && result.quotes.length > 0
            ? 'public, max-age=0, s-maxage=60, stale-while-revalidate=120'
            : 'no-store',
      },
    })
  } catch (error) {
    console.error(
      'Error fetching quotes:',
      error instanceof Error ? error.message : 'unknown error'
    )
    return NextResponse.json({ error: 'Failed to fetch quotes' }, { status: 502 })
  }
}

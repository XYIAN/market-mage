import { NextResponse } from 'next/server'
import { getBusinessNews } from '@/lib/server/news'
import { createRateLimiter, getClientIp } from '@/lib/server/rate-limit'

export const dynamic = 'force-dynamic'

// Per instance only; see src/lib/server/rate-limit.ts for the limitation.
const limiter = createRateLimiter({ limit: 30, windowMs: 60 * 1000 })

export async function GET(request: Request) {
  const rate = limiter.check(getClientIp(request))
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } }
    )
  }

  try {
    const result = await getBusinessNews()
    return NextResponse.json(result, {
      headers: {
        'Cache-Control':
          result.configured && result.articles.length > 0
            ? 'public, max-age=0, s-maxage=900, stale-while-revalidate=1800'
            : 'no-store',
      },
    })
  } catch (error) {
    console.error(
      'Error fetching news:',
      error instanceof Error ? error.message : 'unknown error'
    )
    return NextResponse.json({ error: 'Failed to fetch news' }, { status: 502 })
  }
}

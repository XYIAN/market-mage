import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearProviderEnv, jsonResponse, mockFetch } from '../helpers'

async function loadRoutes() {
  vi.resetModules()
  const quotes = await import('@/app/api/market/quotes/route')
  const news = await import('@/app/api/news/route')
  return { quotes: quotes.GET, news: news.GET }
}

const request = (path: string, ip = '203.0.113.1') =>
  new Request(`http://localhost${path}`, { headers: { 'x-nf-client-connection-ip': ip } })

beforeEach(() => {
  clearProviderEnv()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/market/quotes', () => {
  it('rejects a missing or malformed symbol list with 400', async () => {
    const { quotes } = await loadRoutes()
    expect((await quotes(request('/api/market/quotes'))).status).toBe(400)
    expect((await quotes(request('/api/market/quotes?symbols=../etc'))).status).toBe(400)
  })

  it('answers configured:false and is not cached when no key is set', async () => {
    const fetchMock = mockFetch(() => jsonResponse({}))
    const { quotes } = await loadRoutes()
    const response = await quotes(request('/api/market/quotes?symbols=AAPL'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ configured: false, quotes: [] })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns mapped quotes, cacheable by the browser only, with no key in the body', async () => {
    vi.stubEnv('FINNHUB_API_KEY', 'finnhub-test')
    mockFetch(() => jsonResponse({ c: 110, pc: 100 }))
    const { quotes } = await loadRoutes()

    const response = await quotes(request('/api/market/quotes?symbols=msft,aapl'))
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(JSON.parse(text).quotes.map((q: { symbol: string }) => q.symbol)).toEqual([
      'AAPL',
      'MSFT',
    ])
    // Browser cache only: the CDN cache key on Netlify ignores the query string.
    expect(response.headers.get('cache-control')).toBe('private, max-age=60')
    expect(text).not.toContain('finnhub-test')
  })

  it('does not let anything cache an empty answer', async () => {
    vi.stubEnv('FINNHUB_API_KEY', 'finnhub-test')
    mockFetch(() => jsonResponse({ c: 0, pc: 0 }))
    const { quotes } = await loadRoutes()

    const response = await quotes(request('/api/market/quotes?symbols=ZZZZ'))

    expect(await response.json()).toEqual({ configured: true, quotes: [] })
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('rejects more than 10 symbols', async () => {
    const { quotes } = await loadRoutes()
    const eleven = 'A,B,C,D,E,F,G,H,I,J,K'
    expect((await quotes(request(`/api/market/quotes?symbols=${eleven}`))).status).toBe(400)
  })

  it('cannot be dodged by rotating x-forwarded-for', async () => {
    const { quotes } = await loadRoutes()
    let last = 200
    for (let i = 0; i < 61; i++) {
      last = (
        await quotes(
          new Request('http://localhost/api/market/quotes?symbols=AAPL', {
            headers: { 'x-forwarded-for': `10.0.${i}.1` },
          })
        )
      ).status
    }
    expect(last).toBe(429)
  })

  it('rate-limits one address', async () => {
    const { quotes } = await loadRoutes()
    let last = 200
    for (let i = 0; i < 61; i++) {
      last = (await quotes(request('/api/market/quotes?symbols=AAPL', '198.51.100.9'))).status
    }
    expect(last).toBe(429)
  })
})

describe('GET /api/news', () => {
  it('answers configured:false when no key is set', async () => {
    const { news } = await loadRoutes()
    const response = await news(request('/api/news'))
    expect(await response.json()).toEqual({ configured: false, articles: [] })
  })

  it('works with only the old public-prefixed variable set (deploy fallback)', async () => {
    vi.stubEnv('NEXT_PUBLIC_NEWS_API_KEY', 'legacy-news')
    mockFetch(() =>
      jsonResponse({
        articles: [
          {
            source: { name: 'Example Wire' },
            title: 'Markets close mixed',
            description: null,
            url: 'https://example.com/a',
            publishedAt: '2026-12-14T21:00:00Z',
          },
        ],
      })
    )
    const { news } = await loadRoutes()
    const response = await news(request('/api/news'))
    const body = await response.json()
    expect(body.configured).toBe(true)
    expect(body.articles[0].title).toBe('Markets close mixed')
    expect(response.headers.get('cache-control')).toContain('s-maxage=900')
  })

  it('answers 502 without upstream detail when NewsAPI fails', async () => {
    vi.stubEnv('NEWS_API_KEY', 'news-test')
    mockFetch(() => jsonResponse({ status: 'error', message: 'apiKeyInvalid news-test' }, 401))
    const { news } = await loadRoutes()
    const response = await news(request('/api/news'))
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('news-test')
  })
})

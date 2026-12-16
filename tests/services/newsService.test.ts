import { beforeEach, describe, expect, it, vi } from 'vitest'
import { newsService } from '@/services/newsService'
import { jsonResponse, mockFetch } from '../helpers'

beforeEach(() => {
  newsService.invalidateNewsCache()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const article = {
  id: 'news-0',
  title: 'Live headline',
  description: 'From the server route',
  url: 'https://example.com/a',
  publishedAt: '2026-12-15T00:00:00.000Z',
  source: 'Example',
  sentiment: 'neutral' as const,
}

describe('newsService.getStockNews', () => {
  it('reads the app’s own /api/news route and never calls Yahoo from the browser', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({ configured: true, articles: [article] })
    )

    const news = await newsService.getStockNews()

    expect(news).toEqual([article])
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls).toEqual(['/api/news'])
    expect(urls.some((u) => u.includes('yahoo'))).toBe(false)
  })

  it('falls back to sample headlines when the route has no articles', async () => {
    mockFetch(() => jsonResponse({ configured: false, articles: [] }))
    const news = await newsService.getStockNews()
    expect(news.length).toBeGreaterThan(0)
    expect(news.every((item) => item.url === '#' && item.isSample)).toBe(true)
  })

  it('caches the result for repeat calls', async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({ configured: true, articles: [article] })
    )
    await newsService.getStockNews()
    await newsService.getStockNews()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('hard-coded news content', () => {
  it('marks every crypto headline as sample data', async () => {
    const news = await newsService.getCryptoNews()
    expect(news.length).toBeGreaterThan(0)
    expect(news.every((item) => item.isSample)).toBe(true)
  })

  it('answers without a simulated network delay', async () => {
    const started = Date.now()
    await newsService.getPopularInsights()
    await newsService.getMarketSentiment()
    expect(Date.now() - started).toBeLessThan(200)
  })
})

describe('newsService.getStockNews fallback', () => {
  it.each([429, 502])(
    'does not cache sample headlines after a %s, so live news shows once the route recovers',
    async (status) => {
      mockFetch(() => jsonResponse({ error: 'x' }, status))
      const first = await newsService.getStockNews()
      expect(first.every((item) => item.url === '#')).toBe(true)

      mockFetch(() => jsonResponse({ configured: true, articles: [article] }))
      expect(await newsService.getStockNews()).toEqual([article])
    }
  )

  it('asks the route again while it has no live headlines', async () => {
    mockFetch(() => jsonResponse({ configured: false, articles: [] }))
    await newsService.getStockNews()
    const fetchMock = mockFetch(() =>
      jsonResponse({ configured: false, articles: [] })
    )
    await newsService.getStockNews()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

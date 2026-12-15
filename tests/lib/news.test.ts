import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearNewsCache, getBusinessNews, mapNewsApiResponse } from '@/lib/server/news'
import { clearProviderEnv, headerOf, jsonResponse, mockFetch } from '../helpers'

const article = {
  source: { id: null, name: 'Example Wire' },
  title: 'Markets close mixed',
  description: 'Stocks ended the day mixed.',
  url: 'https://example.com/a',
  publishedAt: '2026-12-14T21:00:00Z',
}

describe('mapNewsApiResponse', () => {
  it('maps articles to NewsItem', () => {
    expect(mapNewsApiResponse({ status: 'ok', articles: [article] })).toEqual([
      {
        id: 'news-0',
        title: 'Markets close mixed',
        description: 'Stocks ended the day mixed.',
        url: 'https://example.com/a',
        publishedAt: '2026-12-14T21:00:00Z',
        source: 'Example Wire',
        sentiment: 'neutral',
      },
    ])
  })

  it('fills gaps and drops removed or untitled articles', () => {
    const items = mapNewsApiResponse({
      articles: [
        { ...article, description: null, source: null },
        { ...article, title: '[Removed]' },
        { ...article, title: null },
      ],
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      description: 'No description available',
      source: 'Unknown',
    })
  })

  it('replaces non-http links', () => {
    const [item] = mapNewsApiResponse({
      articles: [{ ...article, url: 'javascript:alert(1)' }],
    })
    expect(item.url).toBe('#')
  })

  it('returns an empty list for malformed bodies', () => {
    expect(mapNewsApiResponse({ status: 'error', code: 'apiKeyInvalid' })).toEqual([])
    expect(mapNewsApiResponse(null)).toEqual([])
  })
})

describe('getBusinessNews', () => {
  beforeEach(() => {
    clearProviderEnv()
    clearNewsCache()
  })

  it('reports "not configured" without calling NewsAPI when no key is set', async () => {
    const fetchMock = mockFetch(() => jsonResponse({}))
    expect(await getBusinessNews()).toEqual({ configured: false, articles: [] })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends the key in a header and caches the result', async () => {
    vi.stubEnv('NEWS_API_KEY', 'news-test')
    const fetchMock = mockFetch(() => jsonResponse({ articles: [article] }))

    const first = await getBusinessNews()
    const second = await getBusinessNews()

    expect(first.configured).toBe(true)
    expect(first.articles).toHaveLength(1)
    expect(second.articles).toEqual(first.articles)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).not.toContain('news-test')
    expect(headerOf(init, 'X-Api-Key')).toBe('news-test')
  })

  it('throws when NewsAPI answers with an error status', async () => {
    vi.stubEnv('NEWS_API_KEY', 'news-test')
    mockFetch(() => jsonResponse({ status: 'error' }, 401))
    await expect(getBusinessNews()).rejects.toThrow('NewsAPI responded 401')
  })
})

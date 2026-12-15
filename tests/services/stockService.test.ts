import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stockService } from '@/services/stockService'
import { apiUtils, fetchQuotes } from '@/utils/api'
import { jsonResponse, mockFetch } from '../helpers'

const quote = {
  symbol: 'AAPL',
  name: 'Apple Inc.',
  price: 110,
  change: 10,
  changePercent: 10,
  volume: 0,
  marketCap: 0,
  lastUpdated: '2026-12-15T00:00:00.000Z',
}

beforeEach(() => {
  stockService.invalidateCache()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('fetchQuotes (browser → own API)', () => {
  it('calls this app, not a provider, with a canonical symbol list', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ configured: true, quotes: [quote] }))

    expect(await fetchQuotes(['msft', 'AAPL', 'aapl'])).toEqual([quote])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/market/quotes?symbols=AAPL%2CMSFT')
  })

  it('does not call anything for an empty list', async () => {
    const fetchMock = mockFetch(() => jsonResponse({}))
    expect(await fetchQuotes([])).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('throws on an error status', async () => {
    mockFetch(() => jsonResponse({ error: 'x' }, 502))
    await expect(fetchQuotes(['AAPL'])).rejects.toThrow('502')
  })
})

describe('stockService.getStockData', () => {
  it('returns the quotes from the server route', async () => {
    mockFetch(() => jsonResponse({ configured: true, quotes: [quote] }))
    expect(await stockService.getStockData(['AAPL'])).toEqual([quote])
  })

  it('falls back to sample data shaped like StockData when the route fails', async () => {
    mockFetch(() => jsonResponse({ error: 'x' }, 502))
    const data = await stockService.getStockData(['TSLA', 'ZZZZ'])
    expect(data.map((d) => [d.symbol, d.name])).toEqual([
      ['TSLA', 'Tesla Inc.'],
      ['ZZZZ', 'ZZZZ'],
    ])
    for (const item of data) {
      expect(typeof item.price).toBe('number')
      expect(Number.isNaN(Date.parse(item.lastUpdated))).toBe(false)
    }
  })
})

describe('apiUtils', () => {
  it('fetchStockData falls back to sample data when no provider is configured', async () => {
    mockFetch(() => jsonResponse({ configured: false, quotes: [] }))
    const data = await apiUtils.fetchStockData(['AAPL'])
    expect(data).toHaveLength(1)
    expect(data[0].symbol).toBe('AAPL')
  })

  it('fetchNews returns server articles and falls back to sample headlines', async () => {
    const item = {
      id: 'news-0',
      title: 'Markets close mixed',
      description: 'd',
      url: 'https://example.com/a',
      publishedAt: '2026-12-14T21:00:00Z',
      source: 'Example Wire',
      sentiment: 'neutral',
    }
    mockFetch(() => jsonResponse({ configured: true, articles: [item] }))
    expect(await apiUtils.fetchNews()).toEqual([item])

    mockFetch(() => jsonResponse({ configured: false, articles: [] }))
    const fallback = await apiUtils.fetchNews()
    expect(fallback.length).toBeGreaterThanOrEqual(8)
    expect(fallback[0].id).toBe('mock-1')
  })

  it('generateAIInsight returns the validated insight', async () => {
    mockFetch(() =>
      jsonResponse({
        insight: 'Some commentary.',
        generatedAt: '2026-12-15T00:00:00.000Z',
        cached: true,
        disclaimer: 'Not financial advice.',
      })
    )
    expect(await apiUtils.generateAIInsight()).toBe('Some commentary.')
  })

  it('generateAIInsight throws the server message instead of returning filler text', async () => {
    mockFetch(() => jsonResponse({ error: 'AI insights are not configured on this server' }, 503))
    await expect(apiUtils.generateAIInsight()).rejects.toThrow('not configured')

    mockFetch(() => jsonResponse({ insight: '' }))
    await expect(apiUtils.generateAIInsight()).rejects.toThrow('expected format')
  })
})

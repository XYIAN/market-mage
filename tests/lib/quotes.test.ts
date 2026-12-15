import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearQuoteCache,
  getQuotes,
  mapFinnhubQuote,
  mapPolygonPrev,
  parseSymbols,
} from '@/lib/server/quotes'
import { clearProviderEnv, headerOf, jsonResponse, mockFetch } from '../helpers'

describe('parseSymbols', () => {
  it('normalises, de-duplicates and sorts', () => {
    expect(parseSymbols(' msft,AAPL ,aapl,BRK.B')).toEqual(['AAPL', 'BRK.B', 'MSFT'])
  })

  it('rejects missing, empty, malformed and oversized input', () => {
    expect(parseSymbols(null)).toBeNull()
    expect(parseSymbols(' , ')).toBeNull()
    expect(parseSymbols('../etc/passwd')).toBeNull()
    expect(parseSymbols('AAPL,<script>')).toBeNull()
    expect(parseSymbols('TOOLONGSYMBOL')).toBeNull()
    const many = Array.from({ length: 26 }, (_, i) => `A${String.fromCharCode(65 + i)}`)
    expect(parseSymbols(many.join(','))).toBeNull()
  })
})

describe('mapFinnhubQuote', () => {
  it('maps price, change and percent from c / pc', () => {
    const quote = mapFinnhubQuote('AAPL', { c: 110, pc: 100, h: 111, l: 99 })
    expect(quote).toMatchObject({
      symbol: 'AAPL',
      name: 'Apple Inc.',
      price: 110,
      change: 10,
      changePercent: 10,
      volume: 0,
    })
    expect(Number.isNaN(Date.parse(quote!.lastUpdated))).toBe(false)
  })

  it('uses the symbol as name when the company is unknown', () => {
    expect(mapFinnhubQuote('ZZZZ', { c: 5, pc: 4 })?.name).toBe('ZZZZ')
  })

  it('returns null for the all-zero answer Finnhub gives unknown symbols', () => {
    expect(mapFinnhubQuote('NOPE', { c: 0, pc: 0, d: null })).toBeNull()
  })

  it('returns null for malformed bodies', () => {
    expect(mapFinnhubQuote('AAPL', { error: 'limit reached' })).toBeNull()
    expect(mapFinnhubQuote('AAPL', null)).toBeNull()
    expect(mapFinnhubQuote('AAPL', { c: '110', pc: 100 })).toBeNull()
  })

  it('does not divide by zero when there is no previous close', () => {
    expect(mapFinnhubQuote('AAPL', { c: 10, pc: 0 })?.changePercent).toBe(0)
  })
})

describe('mapPolygonPrev', () => {
  it('maps the previous-day bar (close vs open)', () => {
    expect(
      mapPolygonPrev('MSFT', { results: [{ c: 300, o: 240, v: 1000, h: 310 }] })
    ).toMatchObject({
      symbol: 'MSFT',
      name: 'Microsoft Corporation',
      price: 300,
      change: 60,
      changePercent: 25,
      volume: 1000,
      marketCap: 300_000,
    })
  })

  it('returns null when there are no results', () => {
    expect(mapPolygonPrev('MSFT', { results: [] })).toBeNull()
    expect(mapPolygonPrev('MSFT', { status: 'ERROR' })).toBeNull()
  })
})

describe('getQuotes', () => {
  beforeEach(() => {
    clearProviderEnv()
    clearQuoteCache()
  })

  it('reports "not configured" without calling anyone when no key is set', async () => {
    const fetchMock = mockFetch(() => jsonResponse({}))
    expect(await getQuotes(['AAPL'])).toEqual({ configured: false, quotes: [] })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('asks Finnhub first and Polygon only for what is still missing', async () => {
    vi.stubEnv('FINNHUB_API_KEY', 'finnhub-test')
    vi.stubEnv('POLYGON_API_KEY', 'polygon-test')
    const fetchMock = mockFetch((url) => {
      if (url.includes('finnhub.io') && url.includes('symbol=AAPL')) {
        return jsonResponse({ c: 110, pc: 100 })
      }
      if (url.includes('finnhub.io')) return jsonResponse({ c: 0, pc: 0 })
      if (url.includes('polygon.io') && url.includes('/MSFT/')) {
        return jsonResponse({ results: [{ c: 300, o: 240, v: 1000 }] })
      }
      return jsonResponse({}, 404)
    })

    const result = await getQuotes(['AAPL', 'MSFT'])

    expect(result.configured).toBe(true)
    expect(result.quotes.map((q) => [q.symbol, q.price])).toEqual([
      ['AAPL', 110],
      ['MSFT', 300],
    ])
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.filter((u) => u.includes('finnhub.io'))).toHaveLength(2)
    expect(urls.filter((u) => u.includes('polygon.io'))).toEqual([
      expect.stringContaining('/MSFT/'),
    ])
  })

  it('sends keys in headers, never in the URL', async () => {
    vi.stubEnv('FINNHUB_API_KEY', 'finnhub-test')
    vi.stubEnv('POLYGON_API_KEY', 'polygon-test')
    const fetchMock = mockFetch((url) =>
      url.includes('finnhub.io')
        ? jsonResponse({ c: 0, pc: 0 })
        : jsonResponse({ results: [{ c: 1, o: 1, v: 1 }] })
    )

    await getQuotes(['AAPL'])

    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).not.toMatch(/finnhub-test|polygon-test|token=|apiKey=/)
      if (String(url).includes('finnhub.io')) {
        expect(headerOf(init, 'X-Finnhub-Token')).toBe('finnhub-test')
      } else {
        expect(headerOf(init, 'Authorization')).toBe('Bearer polygon-test')
      }
    }
  })

  it('serves repeat requests from the cache', async () => {
    vi.stubEnv('FINNHUB_API_KEY', 'finnhub-test')
    const fetchMock = mockFetch(() => jsonResponse({ c: 110, pc: 100 }))
    await getQuotes(['AAPL'])
    await getQuotes(['AAPL'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('leaves out symbols whose upstream call fails', async () => {
    vi.stubEnv('FINNHUB_API_KEY', 'finnhub-test')
    mockFetch((url) =>
      url.includes('symbol=AAPL') ? jsonResponse({ c: 110, pc: 100 }) : jsonResponse({}, 500)
    )
    const result = await getQuotes(['AAPL', 'MSFT'])
    expect(result.quotes.map((q) => q.symbol)).toEqual(['AAPL'])
  })
})

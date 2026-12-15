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
    const many = Array.from({ length: 11 }, (_, i) => `A${String.fromCharCode(65 + i)}`)
    expect(parseSymbols(many.join(','))).toBeNull()
    expect(parseSymbols(many.slice(0, 10).join(','))).toHaveLength(10)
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

  it('asks Finnhub first and Polygon only for symbols whose Finnhub call failed', async () => {
    vi.stubEnv('FINNHUB_API_KEY', 'finnhub-test')
    vi.stubEnv('POLYGON_API_KEY', 'polygon-test')
    const fetchMock = mockFetch((url) => {
      if (url.includes('finnhub.io') && url.includes('symbol=AAPL')) {
        return jsonResponse({ c: 110, pc: 100 })
      }
      // Finnhub fails for MSFT and does not know ZZZZ.
      if (url.includes('finnhub.io') && url.includes('symbol=MSFT')) return jsonResponse({}, 500)
      if (url.includes('finnhub.io')) return jsonResponse({ c: 0, pc: 0 })
      if (url.includes('polygon.io') && url.includes('/MSFT/')) {
        return jsonResponse({ results: [{ c: 300, o: 240, v: 1000 }] })
      }
      return jsonResponse({}, 404)
    })

    const result = await getQuotes(['AAPL', 'MSFT', 'ZZZZ'])

    expect(result.configured).toBe(true)
    expect(result.quotes.map((q) => [q.symbol, q.price])).toEqual([
      ['AAPL', 110],
      ['MSFT', 300],
    ])
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.filter((u) => u.includes('finnhub.io'))).toHaveLength(3)
    // Not for ZZZZ: a symbol Finnhub does not know is not sent to Polygon too.
    expect(urls.filter((u) => u.includes('polygon.io'))).toEqual([
      expect.stringContaining('/MSFT/'),
    ])
  })

  it('uses Polygon alone when there is no Finnhub key', async () => {
    vi.stubEnv('POLYGON_API_KEY', 'polygon-test')
    const fetchMock = mockFetch(() => jsonResponse({ results: [{ c: 300, o: 240, v: 1000 }] }))
    const result = await getQuotes(['MSFT'])
    expect(result.quotes.map((q) => q.symbol)).toEqual(['MSFT'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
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
    vi.stubEnv('FINNHUB_API_KEY', '')
    await getQuotes(['MSFT'])

    expect(fetchMock).toHaveBeenCalledTimes(2)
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

describe('getQuotes: upstream calls stay bounded', () => {
  const madeUp = Array.from({ length: 10 }, (_, i) => `ZZ${String.fromCharCode(65 + i)}`)
  const count = (mock: ReturnType<typeof mockFetch>, host: string) =>
    mock.mock.calls.filter(([url]) => String(url).includes(host)).length

  beforeEach(() => {
    clearProviderEnv()
    clearQuoteCache()
    vi.stubEnv('FINNHUB_API_KEY', 'finnhub-test')
    vi.stubEnv('POLYGON_API_KEY', 'polygon-test')
  })

  it('asks once about made-up tickers, then remembers they are unknown', async () => {
    const fetchMock = mockFetch((url) =>
      url.includes('finnhub.io') ? jsonResponse({ c: 0, pc: 0 }) : jsonResponse({}, 404)
    )

    expect((await getQuotes(madeUp)).quotes).toEqual([])
    expect(count(fetchMock, 'finnhub.io')).toBe(10)
    expect(count(fetchMock, 'polygon.io')).toBe(0)

    for (let i = 0; i < 20; i++) await getQuotes(madeUp)
    expect(fetchMock).toHaveBeenCalledTimes(10)
  })

  it('asks about an unknown symbol again after five minutes', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = mockFetch(() => jsonResponse({ c: 0, pc: 0 }))
      await getQuotes(['ZZZZ'])
      vi.advanceTimersByTime(4 * 60 * 1000)
      await getQuotes(['ZZZZ'])
      expect(fetchMock).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(60 * 1000 + 1)
      await getQuotes(['ZZZZ'])
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('remembers failed lookups for two minutes', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = mockFetch(() => jsonResponse({}, 500))
      await getQuotes(['AAPL', 'MSFT'])
      // One Finnhub and one Polygon call per symbol, once.
      expect(fetchMock).toHaveBeenCalledTimes(4)
      await getQuotes(['AAPL', 'MSFT'])
      await getQuotes(['AAPL', 'MSFT'])
      expect(fetchMock).toHaveBeenCalledTimes(4)

      vi.advanceTimersByTime(2 * 60 * 1000 + 1)
      await getQuotes(['AAPL'])
      expect(fetchMock).toHaveBeenCalledTimes(6)
    } finally {
      vi.useRealTimers()
    }
  })

  it('pauses a provider that answers 429, honouring Retry-After', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = mockFetch((url) =>
        url.includes('finnhub.io')
          ? new Response('{}', { status: 429, headers: { 'retry-after': '300' } })
          : jsonResponse({ results: [{ c: 1, o: 1, v: 1 }] })
      )
      await getQuotes(['AAPL'])
      expect(count(fetchMock, 'finnhub.io')).toBe(1)

      // New symbols during the pause go straight to Polygon.
      await getQuotes(['MSFT', 'NVDA'])
      vi.advanceTimersByTime(4 * 60 * 1000)
      await getQuotes(['TSLA'])
      expect(count(fetchMock, 'finnhub.io')).toBe(1)
      expect(count(fetchMock, 'polygon.io')).toBe(4)

      vi.advanceTimersByTime(60 * 1000 + 1)
      await getQuotes(['META'])
      expect(count(fetchMock, 'finnhub.io')).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('pauses a provider that rejects the key', async () => {
    vi.stubEnv('POLYGON_API_KEY', '')
    const fetchMock = mockFetch(() => jsonResponse({}, 401))
    await getQuotes(['AAPL'])
    await getQuotes(['MSFT'])
    await getQuotes(['NVDA'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('stops at 30 calls per provider per minute, whatever is asked', async () => {
    vi.stubEnv('POLYGON_API_KEY', '')
    vi.useFakeTimers()
    try {
      const fetchMock = mockFetch(() => jsonResponse({ c: 0, pc: 0 }))
      // 100 different made-up tickers, 10 per request.
      for (let batch = 0; batch < 10; batch++) {
        await getQuotes(Array.from({ length: 10 }, (_, i) => `Q${batch}${i}`))
      }
      expect(fetchMock).toHaveBeenCalledTimes(30)

      vi.advanceTimersByTime(60 * 1000 + 1)
      await getQuotes(['Q99'])
      expect(fetchMock).toHaveBeenCalledTimes(31)
    } finally {
      vi.useRealTimers()
    }
  })
})

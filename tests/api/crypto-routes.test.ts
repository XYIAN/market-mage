import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET as binance } from '@/app/api/crypto/binance/route'
import { GET as coingecko } from '@/app/api/crypto/coingecko/route'
import { GET as coinbaseProducts } from '@/app/api/crypto/coinbase/products/route'
import { GET as coinbaseTicker } from '@/app/api/crypto/coinbase/ticker/[productId]/route'
import { jsonResponse, mockFetch } from '../helpers'
import { resetBinanceCache } from '@/lib/server/binance'

let ipCounter = 0
/** A request from a new client address, so tests do not share a rate-limit bucket. */
const binanceRequest = (
  path = '/api/crypto/binance',
  ip = `198.51.100.${++ipCounter}`
) =>
  new Request(`http://localhost${path}`, {
    headers: { 'x-nf-client-connection-ip': ip },
  })

beforeEach(() => {
  resetBinanceCache()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const routes = [
  {
    name: 'binance',
    call: () => binance(binanceRequest()),
    host: 'api.binance.us/api/v3/ticker/24hr',
  },
  { name: 'coingecko', call: () => coingecko(), host: 'api.coingecko.com' },
  {
    name: 'coinbase products',
    call: () => coinbaseProducts(),
    host: 'api.exchange.coinbase.com/products',
  },
  {
    name: 'coinbase ticker',
    call: () =>
      coinbaseTicker(
        new NextRequest('http://localhost/api/crypto/coinbase/ticker/BTC-USD'),
        {
          params: Promise.resolve({ productId: 'BTC-USD' }),
        }
      ),
    host: 'api.exchange.coinbase.com/products/BTC-USD/ticker',
  },
]

describe.each(routes)('GET /api/crypto ($name)', ({ call, host }) => {
  it('passes the upstream JSON through', async () => {
    const payload = [{ symbol: 'BTCUSDT', lastPrice: '100' }]
    const fetchMock = mockFetch(() => jsonResponse(payload))

    const response = await call()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(payload)
    expect(String(fetchMock.mock.calls[0][0])).toContain(host)
  })

  it('answers 500 with a generic error when the upstream fails', async () => {
    mockFetch(() => jsonResponse({ msg: 'restricted location' }, 451))
    const response = await call()
    expect(response.status).toBe(500)
    expect(Object.keys(await response.json())).toEqual(['error'])
  })

  it('answers 500 when the upstream is unreachable', async () => {
    mockFetch(() => {
      throw new TypeError('fetch failed')
    })
    expect((await call()).status).toBe(500)
  })
})

describe('GET /api/crypto/coinbase/ticker/[productId]', () => {
  const ticker = (productId: string) =>
    coinbaseTicker(
      new NextRequest('http://localhost/api/crypto/coinbase/ticker/x'),
      {
        params: Promise.resolve({ productId }),
      }
    )

  it.each([
    '../../accounts',
    'BTC-USD/../../accounts',
    'BTC-USD?x=1',
    'BTC',
    'BTC_USD',
    '',
  ])('rejects %j with 400 and calls nobody', async (productId) => {
    const fetchMock = mockFetch(() => jsonResponse({}))
    const response = await ticker(productId)
    expect(response.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('accepts a lower-case id and sends it upper-case', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ price: '1' }))
    expect((await ticker('eth-usd')).status).toBe(200)
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      'https://api.exchange.coinbase.com/products/ETH-USD/ticker'
    )
    // The upstream call cannot hang the route: it carries a timeout signal.
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
  })
})

describe('GET /api/crypto/binance', () => {
  it('asks Binance.US (not api.binance.com) for a fixed list of USD pairs', async () => {
    const fetchMock = mockFetch(() => jsonResponse([]))
    await binance(binanceRequest())
    const url = new URL(String(fetchMock.mock.calls[0][0]))
    expect(url.hostname).toBe('api.binance.us')
    const symbols = JSON.parse(
      url.searchParams.get('symbols') ?? '[]'
    ) as string[]
    expect(symbols).toContain('BTCUSD')
    expect(symbols.length).toBeLessThanOrEqual(10)
    expect(symbols.every((s) => /^[A-Z0-9]+USD$/.test(s))).toBe(true)
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('answers repeat requests from memory, whatever the query string', async () => {
    const fetchMock = mockFetch(() => jsonResponse([{ symbol: 'BTCUSD' }]))
    for (const path of [
      '/api/crypto/binance',
      '/api/crypto/binance?x=1',
      '/api/crypto/binance?x=2',
    ]) {
      const response = await binance(binanceRequest(path))
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual([{ symbol: 'BTCUSD' }])
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('shares one upstream request between concurrent callers', async () => {
    const fetchMock = mockFetch(() => jsonResponse([]))
    await Promise.all([
      binance(binanceRequest()),
      binance(binanceRequest()),
      binance(binanceRequest()),
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not cache a failure', async () => {
    mockFetch(() => jsonResponse({}, 503))
    expect((await binance(binanceRequest())).status).toBe(500)
    const fetchMock = mockFetch(() => jsonResponse([]))
    expect((await binance(binanceRequest())).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rate-limits one address', async () => {
    mockFetch(() => jsonResponse([]))
    let last = 0
    for (let i = 0; i < 31; i++) {
      last = (
        await binance(binanceRequest('/api/crypto/binance', '203.0.113.9'))
      ).status
    }
    expect(last).toBe(429)
  })
})

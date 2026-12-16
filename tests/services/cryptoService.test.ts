import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { jsonResponse, mockFetch } from '../helpers'

// The service starts a 10-minute refresh timer when it is imported.
let cryptoService: typeof import('@/services/cryptoService').cryptoService

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  cryptoService = (await import('@/services/cryptoService')).cryptoService
})
afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  cryptoService.invalidateCache()
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => {})
  }
})

const products = [
  {
    id: 'BTC-USD',
    base_currency: 'BTC',
    quote_currency: 'USD',
    display_name: 'BTC/USD',
    status: 'online',
    trading_disabled: false,
  },
  {
    id: 'ETH-EUR',
    base_currency: 'ETH',
    quote_currency: 'EUR',
    display_name: 'ETH/EUR',
    status: 'online',
    trading_disabled: false,
  },
  {
    id: 'OLD-USD',
    base_currency: 'OLD',
    quote_currency: 'USD',
    display_name: 'OLD/USD',
    status: 'delisted',
    trading_disabled: false,
  },
  {
    id: 'OFF-USD',
    base_currency: 'OFF',
    quote_currency: 'USD',
    display_name: 'OFF/USD',
    status: 'online',
    trading_disabled: true,
  },
]
const binanceTickers = [
  {
    symbol: 'ETHUSD',
    lastPrice: '2000.456',
    priceChangePercent: '-1.5',
    volume: '10',
    count: 22296,
  },
  {
    symbol: 'BTCUSD',
    lastPrice: '1.00',
    priceChangePercent: '3',
    volume: '1',
    count: 44154,
  },
  {
    symbol: 'SOLUSDT',
    lastPrice: '150',
    priceChangePercent: '0.25',
    volume: '3',
    count: 13010,
  },
  {
    symbol: 'ETHBTC',
    lastPrice: '0.05',
    priceChangePercent: '0',
    volume: '1',
    count: 500,
  },
  // Sub-dollar price, enough trades.
  {
    symbol: 'DOGEUSD',
    lastPrice: '0.04429',
    priceChangePercent: '1',
    volume: '4000000',
    count: 1014,
  },
  // Thin pair: 3 trades in 24 h, so its last price may be hours old.
  {
    symbol: 'LTCUSD',
    lastPrice: '39.86',
    priceChangePercent: '0',
    volume: '0.8',
    count: 3,
  },
]

function mockUpstreams(overrides: Record<string, () => Response> = {}) {
  return mockFetch((url) => {
    for (const [fragment, respond] of Object.entries(overrides)) {
      if (url.includes(fragment)) return respond()
    }
    if (url.endsWith('/api/crypto/coinbase/products'))
      return jsonResponse(products)
    if (url.includes('/api/crypto/coinbase/ticker/BTC-USD')) {
      return jsonResponse({
        price: '50000.129',
        volume: '2',
        time: '2026-12-15T00:00:00Z',
      })
    }
    if (url.endsWith('/api/crypto/binance')) return jsonResponse(binanceTickers)
    return jsonResponse({ error: 'unexpected' }, 404)
  })
}

describe('cryptoService.getCryptoData', () => {
  it('maps Coinbase USD pairs that are online and tradable', async () => {
    const fetchMock = mockUpstreams()
    const data = await cryptoService.getCryptoData()

    const btc = data.find((d) => d.symbol === 'BTC')
    expect(btc).toMatchObject({
      symbol: 'BTC',
      name: 'BTC/USD',
      price: '50000.13',
      marketCap: 50000.129 * 2,
      lastUpdated: '2026-12-15T00:00:00Z',
    })
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.some((u) => u.includes('ETH-EUR'))).toBe(false)
    expect(urls.some((u) => u.includes('OLD-USD'))).toBe(false)
    expect(urls.some((u) => u.includes('OFF-USD'))).toBe(false)
  })

  it('maps Binance.US USD pairs and formats the signed change', async () => {
    mockUpstreams()
    const eth = (await cryptoService.getCryptoData()).find(
      (d) => d.symbol === 'ETH'
    )
    expect(eth).toMatchObject({
      symbol: 'ETH',
      name: 'ETH',
      price: '2000.46',
      change: '-1.50%',
      marketCap: 2000.456 * 10,
    })
  })

  it('strips a USDT quote as well as USD', async () => {
    mockUpstreams()
    const sol = (await cryptoService.getCryptoData()).find(
      (d) => d.symbol === 'SOL'
    )
    expect(sol).toMatchObject({
      symbol: 'SOL',
      price: '150.00',
      change: '+0.25%',
    })
  })

  it('keeps the Coinbase entry when both sources have the symbol', async () => {
    mockUpstreams()
    const data = await cryptoService.getCryptoData()
    expect(data.filter((d) => d.symbol === 'BTC')).toHaveLength(1)
    expect(data.find((d) => d.symbol === 'BTC')?.name).toBe('BTC/USD')
    expect(data.some((d) => d.symbol === 'ETHBTC')).toBe(false)
  })

  it('still returns the other source when one upstream fails', async () => {
    mockUpstreams({
      '/api/crypto/binance': () => jsonResponse({ error: 'x' }, 500),
    })
    const data = await cryptoService.getCryptoData()
    expect(data.map((d) => d.symbol)).toEqual(['BTC'])
  })
})

describe('Binance.US data quality', () => {
  it('keeps sub-dollar prices readable instead of rounding to 2 decimals', async () => {
    mockUpstreams()
    const doge = (await cryptoService.getCryptoData()).find(
      (d) => d.symbol === 'DOGE'
    )
    expect(doge?.price).toBe('0.04429')
  })

  it('leaves out pairs with too few trades in 24 hours', async () => {
    mockUpstreams()
    const data = await cryptoService.getCryptoData()
    expect(data.some((d) => d.symbol === 'LTC')).toBe(false)
    expect(data.some((d) => d.symbol === 'ETH')).toBe(true)
  })
})

describe('cryptoService.getCryptoData without live data', () => {
  it('shows no made-up rows and does not cache the failure', async () => {
    mockUpstreams({
      '/api/crypto/coinbase/products': () => jsonResponse({}, 503),
      '/api/crypto/binance': () => jsonResponse({}, 503),
    })
    await expect(cryptoService.getCryptoData()).rejects.toThrow(
      'Live crypto prices are unavailable right now'
    )

    // Once a source recovers, the next request gets live rows.
    mockUpstreams()
    const data = await cryptoService.getCryptoData()
    expect(data.some((d) => d.symbol === 'BTC')).toBe(true)
  })
})

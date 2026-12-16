import { cacheManager, CACHE_KEYS, withCache } from '@/utils/cache'
import { fetchQuotes } from '@/utils/api'

interface StockData {
  symbol: string
  name: string
  price: number
  change: number
  changePercent: number
  volume: number
  marketCap: number
  lastUpdated: string
  isSample?: boolean
}

class StockService {
  private readonly STOCK_CACHE_TTL = 2 * 60 * 1000 // 2 minutes

  async getStockData(symbols: string[]): Promise<StockData[]> {
    return withCache(
      `${CACHE_KEYS.STOCK_DATA}_${symbols.join(',')}`,
      async () => {
        try {
          // Finnhub and Polygon are queried by the server-side quotes route.
          // No provider configured, or nothing known for these symbols:
          // show labelled sample rows instead of an empty table.
          const quotes = await fetchQuotes(symbols)
          return quotes.length > 0 ? quotes : this.getMockStockData(symbols)
        } catch (error) {
          console.error('Error fetching stock data:', error)
          return this.getMockStockData(symbols)
        }
      },
      this.STOCK_CACHE_TTL
    )
  }

  private getMockStockData(symbols: string[]): StockData[] {
    return symbols.map((symbol) => {
      const basePrice = this.getBasePrice(symbol)
      const changePercent = (Math.random() - 0.5) * 8 // -4% to +4%
      const change = basePrice * (changePercent / 100)
      const volume = Math.floor(Math.random() * 5000000) + 500000
      const marketCap = basePrice * volume * (Math.random() * 5 + 1)

      return {
        symbol,
        name: this.getCompanyName(symbol),
        price: basePrice + change,
        change,
        changePercent,
        volume,
        marketCap,
        lastUpdated: new Date().toISOString(),
        isSample: true,
      }
    })
  }

  private getBasePrice(symbol: string): number {
    const basePrices: Record<string, number> = {
      AAPL: 150,
      GOOGL: 2800,
      MSFT: 300,
      AMZN: 3300,
      TSLA: 800,
      META: 300,
      NVDA: 500,
      NFLX: 500,
      AMD: 100,
      INTC: 50,
      CRM: 200,
      ORCL: 80,
      IBM: 140,
      CSCO: 50,
      ADBE: 400,
      PYPL: 200,
      NKE: 150,
      DIS: 180,
      WMT: 140,
      JPM: 150,
    }
    return basePrices[symbol] || 100
  }

  private getCompanyName(symbol: string): string {
    const companyNames: Record<string, string> = {
      AAPL: 'Apple Inc.',
      GOOGL: 'Alphabet Inc.',
      MSFT: 'Microsoft Corporation',
      AMZN: 'Amazon.com Inc.',
      TSLA: 'Tesla Inc.',
      META: 'Meta Platforms Inc.',
      NVDA: 'NVIDIA Corporation',
      NFLX: 'Netflix Inc.',
      AMD: 'Advanced Micro Devices',
      INTC: 'Intel Corporation',
      CRM: 'Salesforce Inc.',
      ORCL: 'Oracle Corporation',
      IBM: 'International Business Machines',
      CSCO: 'Cisco Systems Inc.',
      ADBE: 'Adobe Inc.',
      PYPL: 'PayPal Holdings Inc.',
      NKE: 'Nike Inc.',
      DIS: 'The Walt Disney Company',
      WMT: 'Walmart Inc.',
      JPM: 'JPMorgan Chase & Co.',
    }
    return companyNames[symbol] || symbol
  }

  async searchStocks(query: string): Promise<StockData[]> {
    // This would typically call a search API
    // For now, we'll filter from a predefined list
    const allSymbols = [
      'AAPL',
      'GOOGL',
      'MSFT',
      'AMZN',
      'TSLA',
      'META',
      'NVDA',
      'NFLX',
      'AMD',
      'INTC',
      'CRM',
      'ORCL',
      'IBM',
      'CSCO',
      'ADBE',
      'PYPL',
      'NKE',
      'DIS',
      'WMT',
      'JPM',
    ]

    const filteredSymbols = allSymbols.filter(
      (symbol) =>
        symbol.toLowerCase().includes(query.toLowerCase()) ||
        this.getCompanyName(symbol).toLowerCase().includes(query.toLowerCase())
    )

    return this.getStockData(filteredSymbols.slice(0, 10))
  }

  invalidateCache(): void {
    cacheManager.invalidate(CACHE_KEYS.STOCK_DATA)
  }
}

export const stockService = new StockService()

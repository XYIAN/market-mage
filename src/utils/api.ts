import { StockData, CryptoData, NewsItem } from '@/types'
import { insightResponseSchema } from '@/lib/insight-schema'

// Market data is fetched through this app's own route handlers
// (/api/market/quotes, /api/news). The provider keys stay on the server.

export const apiUtils = {
  // Fetch stock data for multiple symbols through the server-side quotes route
  fetchStockData: async (symbols: string[]): Promise<StockData[]> => {
    try {
      const quotes = await fetchQuotes(symbols)
      if (quotes.length > 0) {
        return quotes
      }

      // No provider configured or no data returned: fall back to mock data
      return generateMockStockData(symbols)
    } catch (error) {
      console.error('Error fetching stock data:', error)
      return generateMockStockData(symbols)
    }
  },

  // Fetch crypto data for multiple symbols (using only free APIs)
  fetchCryptoData: async (symbols: string[]): Promise<CryptoData[]> => {
    try {
      // Use only free APIs for crypto data - no Alpha Vantage
      const mockData = symbols.map((symbol) => {
        const basePrice = getCryptoBasePrice(symbol)
        const changePercent = (Math.random() - 0.5) * 10 // Random change between -5% and +5%
        const change = basePrice * (changePercent / 100)

        return {
          symbol: symbol,
          name: getCryptoName(symbol),
          price: (basePrice + change).toFixed(2),
          change: change.toFixed(2),
          volume: Math.floor(Math.random() * 1000000000).toLocaleString(), // Mock volume as string
          marketCap: Math.floor(Math.random() * 1000000000000), // Mock market cap
          lastUpdated: new Date().toISOString(),
          isSample: true,
        }
      })

      return mockData
    } catch (error) {
      console.error('Error fetching crypto data:', error)
      // Return mock crypto data if API fails
      return [
        {
          symbol: 'BTC',
          name: 'Bitcoin',
          price: (45000 + Math.random() * 5000).toFixed(2),
          change: ((Math.random() - 0.5) * 2000).toFixed(2),
          marketCap: Math.floor(800000000000 + Math.random() * 100000000000),
          volume: Math.floor(Math.random() * 1000000000).toLocaleString(),
          lastUpdated: new Date().toISOString(),
          isSample: true,
        },
        {
          symbol: 'ETH',
          name: 'Ethereum',
          price: (3000 + Math.random() * 500).toFixed(2),
          change: ((Math.random() - 0.5) * 200).toFixed(2),
          marketCap: Math.floor(350000000000 + Math.random() * 50000000000),
          volume: Math.floor(Math.random() * 500000000).toLocaleString(),
          lastUpdated: new Date().toISOString(),
          isSample: true,
        },
        {
          symbol: 'ADA',
          name: 'Cardano',
          price: (1.5 + Math.random() * 0.5).toFixed(4),
          change: ((Math.random() - 0.5) * 0.2).toFixed(4),
          marketCap: Math.floor(50000000000 + Math.random() * 10000000000),
          volume: Math.floor(Math.random() * 100000000).toLocaleString(),
          lastUpdated: new Date().toISOString(),
          isSample: true,
        },
      ]
    }
  },

  /**
   * Live headlines from the app's own /api/news route. Throws when the route
   * fails (429, 502, network); returns [] when no key is configured or there
   * is nothing to show. Never returns sample data.
   */
  fetchLiveNews: async (): Promise<NewsItem[]> => {
    const response = await fetch('/api/news')
    if (!response.ok) {
      throw new Error(`Failed to fetch news: ${response.status}`)
    }
    const data: { articles?: NewsItem[] } = await response.json()
    return data.articles ?? []
  },

  /** Sample headlines, for when no live news is available. */
  getSampleNews: (): NewsItem[] => [
    {
      id: 'mock-1',
      title: 'Market Update: Tech Stocks Rally on Strong Earnings',
      description:
        'Major technology companies report better-than-expected quarterly results, driving market optimism.',
      url: '#',
      isSample: true,
      publishedAt: new Date().toISOString(),
      source: 'Market News',
      sentiment: 'neutral',
    },
    {
      id: 'mock-2',
      title: 'Federal Reserve Signals Potential Rate Changes',
      description:
        'Central bank officials hint at possible adjustments to monetary policy in upcoming meetings.',
      url: '#',
      isSample: true,
      publishedAt: new Date().toISOString(),
      source: 'Financial Times',
      sentiment: 'neutral',
    },
    {
      id: 'mock-3',
      title: 'Oil Prices Stabilize After Recent Volatility',
      description:
        'Crude oil markets find equilibrium following weeks of geopolitical uncertainty.',
      url: '#',
      isSample: true,
      publishedAt: new Date().toISOString(),
      source: 'Energy Report',
      sentiment: 'neutral',
    },
    {
      id: 'mock-4',
      title: 'Cryptocurrency Market Shows Signs of Recovery',
      description:
        'Bitcoin and Ethereum lead digital asset rally as institutional adoption continues to grow.',
      url: '#',
      isSample: true,
      publishedAt: new Date().toISOString(),
      source: 'Crypto Daily',
      sentiment: 'neutral',
    },
    {
      id: 'mock-5',
      title: 'Global Markets React to Economic Data Release',
      description:
        'International markets respond to latest economic indicators and policy announcements.',
      url: '#',
      isSample: true,
      publishedAt: new Date().toISOString(),
      source: 'Global Finance',
      sentiment: 'neutral',
    },
    {
      id: 'mock-6',
      title: 'Earnings Season Brings Mixed Results',
      description:
        'Corporate earnings reports show varied performance across different market sectors.',
      url: '#',
      isSample: true,
      publishedAt: new Date().toISOString(),
      source: 'Earnings Watch',
      sentiment: 'neutral',
    },
    {
      id: 'mock-7',
      title: 'Green Energy Stocks Continue Momentum',
      description:
        'Renewable energy sector maintains strong performance amid climate policy developments.',
      url: '#',
      isSample: true,
      publishedAt: new Date().toISOString(),
      source: 'Green Finance',
      sentiment: 'neutral',
    },
    {
      id: 'mock-8',
      title: 'Retail Sector Adapts to Digital Transformation',
      description:
        'Traditional retailers embrace e-commerce and digital technologies to meet changing consumer demands.',
      url: '#',
      isSample: true,
      publishedAt: new Date().toISOString(),
      source: 'Retail Insights',
      sentiment: 'neutral',
    },
  ],

  // Live headlines, or sample headlines when there are none.
  fetchNews: async (): Promise<NewsItem[]> => {
    let articles: NewsItem[] = []
    try {
      articles = await apiUtils.fetchLiveNews()
    } catch (error) {
      console.error('Error fetching news:', error)
    }
    // No key configured, an upstream failure or an empty answer: sample headlines.
    return articles.length > 0 ? articles : apiUtils.getSampleNews()
  },

  // Generate (or fetch today's cached) AI market commentary.
  // Throws when the server cannot provide one, so callers never store an
  // error message as if it were an insight.
  generateAIInsight: async (): Promise<{
    insight: string
    generatedAt: string
  }> => {
    const response = await fetch('/api/ai-insight', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    })

    const body: unknown = await response.json().catch(() => null)

    if (!response.ok) {
      const message =
        body && typeof body === 'object' && 'error' in body
          ? String((body as { error: unknown }).error)
          : 'Failed to generate AI insight'
      throw new Error(message)
    }

    const parsed = insightResponseSchema.safeParse(body)
    if (!parsed.success) {
      throw new Error('The AI insight response was not in the expected format')
    }

    return {
      insight: parsed.data.insight,
      generatedAt: parsed.data.generatedAt,
    }
  },
}

// The server route accepts at most this many symbols per request
const QUOTES_BATCH_SIZE = 10

// Fetches quotes from this app's server-side route (keys never reach the browser)
export async function fetchQuotes(symbols: string[]): Promise<StockData[]> {
  // Sorted and de-duplicated so identical watchlists share cached URLs
  const list = [...new Set(symbols.map((s) => s.trim().toUpperCase()))]
    .filter(Boolean)
    .sort()
  if (list.length === 0) return []

  const batches: string[][] = []
  for (let i = 0; i < list.length; i += QUOTES_BATCH_SIZE) {
    batches.push(list.slice(i, i + QUOTES_BATCH_SIZE))
  }

  const results = await Promise.all(
    batches.map(async (batch) => {
      const response = await fetch(
        `/api/market/quotes?symbols=${encodeURIComponent(batch.join(','))}`
      )
      if (!response.ok) {
        throw new Error(`Failed to fetch quotes: ${response.status}`)
      }
      const data: { quotes?: StockData[] } = await response.json()
      return data.quotes ?? []
    })
  )
  return results.flat()
}

function generateMockStockData(symbols: string[]): StockData[] {
  return symbols.map((symbol) => {
    const basePrice = getBasePrice(symbol)
    const changePercent = (Math.random() - 0.5) * 8 // -4% to +4%
    const change = basePrice * (changePercent / 100)
    const volume = Math.floor(Math.random() * 500000) + 500000

    return {
      symbol,
      name: getCompanyName(symbol),
      price: basePrice + change,
      change,
      changePercent,
      volume,
      marketCap: (basePrice + change) * volume * (Math.random() * 5 + 1),
      lastUpdated: new Date().toISOString(),
      isSample: true,
    }
  })
}

// Helper function to get base price for symbols
function getBasePrice(symbol: string): number {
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

// Helper function to get company names
function getCompanyName(symbol: string): string {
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

// Helper function to get crypto base price
function getCryptoBasePrice(symbol: string): number {
  const basePrices: Record<string, number> = {
    BTC: 45000,
    ETH: 3000,
    ADA: 1.5,
  }
  return basePrices[symbol] || 100
}

// Helper function to get crypto name
function getCryptoName(symbol: string): string {
  const cryptoNames: Record<string, string> = {
    BTC: 'Bitcoin',
    ETH: 'Ethereum',
    ADA: 'Cardano',
  }
  return cryptoNames[symbol] || symbol
}

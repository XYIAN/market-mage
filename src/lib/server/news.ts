import 'server-only'
import { z } from 'zod'
import type { NewsItem } from '@/types'
import { getProviderKey } from './env'

const REQUEST_TIMEOUT_MS = 8000
const NEWS_TTL_MS = 15 * 60 * 1000
/** After a failed call NewsAPI is not asked again for this long. */
const FAILURE_PAUSE_MS = 2 * 60 * 1000
/** Longer pause when NewsAPI says the quota is used up or rejects the key or plan. */
const REFUSED_PAUSE_MS = 15 * 60 * 1000

const newsApiSchema = z.object({
  articles: z.array(
    z.object({
      title: z.string().nullish(),
      description: z.string().nullish(),
      url: z.string().nullish(),
      publishedAt: z.string().nullish(),
      source: z.object({ name: z.string().nullish() }).nullish(),
    })
  ),
})

function safeHttpUrl(value: string | null | undefined): string {
  if (!value) return '#'
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? value : '#'
  } catch {
    return '#'
  }
}

/** Maps a NewsAPI `top-headlines` body to the app's NewsItem shape. */
export function mapNewsApiResponse(body: unknown): NewsItem[] {
  const parsed = newsApiSchema.safeParse(body)
  if (!parsed.success) return []
  return parsed.data.articles
    .filter((article) => article.title && article.title !== '[Removed]')
    .map((article, index) => ({
      id: `news-${index}`,
      title: article.title as string,
      description: article.description || 'No description available',
      url: safeHttpUrl(article.url),
      publishedAt: article.publishedAt || new Date().toISOString(),
      source: article.source?.name || 'Unknown',
      sentiment: 'neutral' as const,
    }))
}

let cached: { articles: NewsItem[]; expiresAt: number } | null = null
/** Failures are remembered too, so a failing upstream is not called on every request. */
let pausedUntil = 0

export interface NewsResult {
  configured: boolean
  articles: NewsItem[]
}

/**
 * Fetches US business headlines server-side; cached per instance for 15
 * minutes. A failure pauses upstream calls for a few minutes.
 */
export async function getBusinessNews(): Promise<NewsResult> {
  const key = getProviderKey('NEWS_API_KEY')
  if (!key) return { configured: false, articles: [] }

  const now = Date.now()
  if (cached && cached.expiresAt > now) {
    return { configured: true, articles: cached.articles }
  }

  if (now < pausedUntil) {
    throw new Error('NewsAPI is paused after a recent failure')
  }

  let response: Response
  try {
    response = await fetch(
      'https://newsapi.org/v2/top-headlines?country=us&category=business&pageSize=20',
      {
        headers: { 'X-Api-Key': key, 'User-Agent': 'market-mage' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        cache: 'no-store',
      }
    )
  } catch (error) {
    pausedUntil = now + FAILURE_PAUSE_MS
    throw error
  }
  if (!response.ok) {
    const refused = [401, 403, 426, 429].includes(response.status)
    pausedUntil = now + (refused ? REFUSED_PAUSE_MS : FAILURE_PAUSE_MS)
    throw new Error(`NewsAPI responded ${response.status}`)
  }

  const articles = mapNewsApiResponse(await response.json())
  cached = { articles, expiresAt: now + NEWS_TTL_MS }
  return { configured: true, articles }
}

/** Test hook: clears the per-instance news cache. */
export function clearNewsCache(): void {
  cached = null
  pausedUntil = 0
}

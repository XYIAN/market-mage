'use client'

import { useState, useEffect } from 'react'
import { NewsCarousel } from '@/components'
import { NewsItem } from '@/types'
import { newsService } from '@/services/newsService'

export const CryptoNewsCarousel = () => {
  const [news, setNews] = useState<NewsItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Loaded once; state is set only in promise callbacks.
  useEffect(() => {
    let active = true
    newsService
      .getCryptoNews()
      .then(
        (data) => {
          if (active) setNews(data)
        },
        (err: unknown) => {
          if (!active) return
          setError(
            err instanceof Error ? err.message : 'Failed to fetch crypto news'
          )
          console.error('Error fetching crypto news:', err)
        }
      )
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  if (error) {
    return (
      <div className="w-full">
        <div className="text-center mb-4">
          <h2 className="text-xl font-semibold">Latest Crypto News</h2>
        </div>
        <div className="text-center py-8">
          <p className="text-gray-400">Error loading news: {error}</p>
        </div>
      </div>
    )
  }

  return (
    <NewsCarousel news={news} loading={loading} title="Latest Crypto News" />
  )
}

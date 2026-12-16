'use client'

import {
  HeroSection,
  FeatureCards,
  StatsSection,
  AIInsightPreview,
  CallToAction,
} from '@/components'
import { useEffect } from 'react'
import { useStockData } from '@/hooks/useStockData'
import { useAIInsight } from '@/hooks/useAIInsight'

export default function HomePage() {
  const { stockData } = useStockData([])
  const { insight, loadInsight } = useAIInsight()

  // Today's insight, if this browser already fetched one (localStorage).
  useEffect(() => {
    loadInsight()
  }, [loadInsight])

  return (
    <div className="min-h-screen">
      {/* Main Content */}
      <div className="max-w-6xl mx-auto py-6">
        {/* Hero Section */}
        <HeroSection />

        {/* Features Grid */}
        <FeatureCards />

        {/* Quick Stats */}
        {stockData.length > 0 && <StatsSection />}

        {/* Latest AI Insight Preview */}
        {insight && <AIInsightPreview insight={insight} />}

        {/* Call to Action */}
        <CallToAction />
      </div>
    </div>
  )
}

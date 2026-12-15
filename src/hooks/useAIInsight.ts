'use client'

import { useState, useCallback } from 'react'
import { AIInsight } from '@/types'
import { storageUtils } from '@/utils/storage'
import { dateUtils } from '@/utils/date'
import { apiUtils } from '@/utils/api'

export const useAIInsight = () => {
  const [insight, setInsight] = useState<AIInsight | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadInsight = useCallback(() => {
    const storedInsight = storageUtils.getAIInsight()
    if (storedInsight) {
      setInsight(storedInsight)
    }
  }, [])

  // Resolves to true when a new insight was stored, false when it failed
  const generateInsight = useCallback(async (): Promise<boolean> => {
    setLoading(true)
    setError(null)

    try {
      // generatedAt is the server's time of generation: a cached insight keeps
      // the time it was written, not the time of this click.
      const { insight: content, generatedAt } =
        await apiUtils.generateAIInsight()
      const expiresAt = dateUtils.getNextDayStart()

      const newInsight: AIInsight = {
        id: crypto.randomUUID(),
        content,
        generatedAt,
        expiresAt: expiresAt.toISOString(),
      }

      storageUtils.setAIInsight(newInsight)
      setInsight(newInsight)

      // Toast will be handled by the component using this hook
      return true
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to generate AI insight'
      )
      return false
    } finally {
      setLoading(false)
    }
  }, [])

  const canGenerateInsight = useCallback(() => {
    const lastInsight = storageUtils.getAIInsight()
    if (!lastInsight) return true

    return dateUtils.isNewDay(lastInsight.generatedAt)
  }, [])

  return {
    insight,
    loading,
    error,
    loadInsight,
    generateInsight,
    canGenerateInsight,
  }
}

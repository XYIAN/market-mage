'use client'

import { useState, useEffect, useCallback } from 'react'
import { StockData } from '@/types'
import { apiUtils } from '@/utils/api'
import { useWizardToast } from '@/components/layout/WizardToastProvider'
import { createWizardToast } from '@/utils/toast'

export const useStockData = (symbols: string[]) => {
  const [stockData, setStockData] = useState<StockData[]>([])
  const [loading, setLoading] = useState(symbols.length > 0)
  const [error, setError] = useState<string | null>(null)
  const { show } = useWizardToast()

  // State is set only in promise callbacks, never synchronously, so calling
  // this from the effect below does not cascade renders.
  const fetchStockData = useCallback(() => {
    if (!symbols.length) return Promise.resolve()

    return apiUtils
      .fetchStockData(symbols)
      .then(
        (data) => {
          setError(null)
          setStockData(data)
          show(
            createWizardToast({
              action: 'stock',
              success: true,
              customMessage: `📈 Stock prophecy revealed! ${symbols.length} symbols updated.`,
            })
          )
        },
        (err: unknown) => {
          console.error(
            `Error fetching stock data for ${symbols.join(', ')}:`,
            err
          )
          setError(
            err instanceof Error ? err.message : 'Failed to fetch stock data'
          )
          show(
            createWizardToast({
              action: 'stock',
              success: false,
              customMessage: `📉 The market oracle is silent. Stock data unavailable.`,
            })
          )
        }
      )
      .finally(() => setLoading(false))
  }, [symbols, show])

  // Loading starts as true when there is something to fetch.
  useEffect(() => {
    fetchStockData()
  }, [fetchStockData])

  const refresh = useCallback(() => {
    if (!symbols.length) return Promise.resolve()
    setLoading(true)
    return fetchStockData()
  }, [symbols, fetchStockData])

  return {
    stockData,
    loading,
    error,
    refresh,
  }
}

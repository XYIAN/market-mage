'use client'

import { useState, useEffect, useCallback } from 'react'
import { StockData } from '@/types'
import { apiUtils } from '@/utils/api'
import { useWizardToast } from '@/components/layout/WizardToastProvider'
import { createWizardToast } from '@/utils/toast'

export const useStockData = (symbols: string[]) => {
  const [stockData, setStockData] = useState<StockData[]>([])
  // Loading is derived, not set from an effect: it is true while the data
  // on screen belongs to a different symbol list than the one requested
  // (first load, and every change of `symbols`), and during refresh().
  const symbolsKey = symbols.join(',')
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const loading = (symbols.length > 0 && loadedKey !== symbolsKey) || refreshing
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
      .finally(() => {
        setLoadedKey(symbolsKey)
        setRefreshing(false)
      })
  }, [symbols, symbolsKey, show])

  useEffect(() => {
    fetchStockData()
  }, [fetchStockData])

  const refresh = useCallback(() => {
    if (!symbols.length) return Promise.resolve()
    setRefreshing(true)
    return fetchStockData()
  }, [symbols, fetchStockData])

  return {
    stockData,
    loading,
    error,
    refresh,
  }
}

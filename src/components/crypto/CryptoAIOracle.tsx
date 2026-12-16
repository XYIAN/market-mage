'use client'

import { Card } from 'primereact/card'
import { Button } from 'primereact/button'
import { Chip } from 'primereact/chip'
import { CryptoAsset } from '@/types/crypto'
import { useAIInsight } from '@/hooks/useAIInsight'
import { InsightDisclaimer } from '@/components/common'

interface CryptoAIOracleProps {
  assets: CryptoAsset[]
  refreshCount: number
  onRefreshCountChange: (count: number) => void
  lastRefresh?: Date
}

export function CryptoAIOracle({
  assets,
  refreshCount,
  onRefreshCountChange,
  lastRefresh,
}: CryptoAIOracleProps) {
  const { insight, loading, error, generateInsight } = useAIInsight()

  const maxRefreshes = 5
  const remainingRefreshes = maxRefreshes - refreshCount
  const canRefresh = remainingRefreshes > 0

  // Shows the model's answer from /api/ai-insight. That is one general
  // market commentary per day, shared by every visitor; it is not an
  // analysis of the assets selected here, and the card says so.
  const generateCryptoInsights = async () => {
    if (!canRefresh) return
    if (await generateInsight()) {
      onRefreshCountChange(refreshCount + 1)
    }
  }

  const formatTimeAgo = (date: Date) => {
    const now = new Date()
    const diffInMinutes = Math.floor(
      (now.getTime() - date.getTime()) / (1000 * 60)
    )

    if (diffInMinutes < 1) return 'Just now'
    if (diffInMinutes < 60) return `${diffInMinutes}m ago`

    const diffInHours = Math.floor(diffInMinutes / 60)
    if (diffInHours < 24) return `${diffInHours}h ago`

    const diffInDays = Math.floor(diffInHours / 24)
    return `${diffInDays}d ago`
  }

  return (
    <Card title="AI Oracle" className="h-full">
      <div className="flex justify-between items-center mb-4">
        <h3 className="text-lg font-semibold">
          Today&apos;s AI market insight
        </h3>
        <div className="flex items-center space-x-2">
          <Chip
            label={`${remainingRefreshes}/${maxRefreshes} refreshes left`}
            className={
              remainingRefreshes > 2
                ? 'bg-green-100 text-green-800'
                : remainingRefreshes > 0
                  ? 'bg-yellow-100 text-yellow-800'
                  : 'bg-red-100 text-red-800'
            }
          />
          <Button
            label="Get Insights"
            icon="pi pi-refresh"
            onClick={generateCryptoInsights}
            disabled={!canRefresh || loading}
            loading={loading}
            className="p-button-sm"
          />
        </div>
      </div>

      {assets.length === 0 ? (
        <div className="text-center py-8">
          <i className="pi pi-brain text-4xl text-gray-400 mb-4"></i>
          <p className="text-gray-500 mb-2">No crypto assets added</p>
          <p className="text-sm text-gray-400">
            Add some cryptocurrencies to get AI-powered insights
          </p>
        </div>
      ) : !insight ? (
        <div className="text-center py-8">
          <i className="pi pi-chart-line text-4xl text-gray-400 mb-4"></i>
          <p className="text-gray-500 mb-4">
            {error
              ? `Could not load an insight: ${error}`
              : 'No insight loaded yet'}
          </p>
          <Button
            label="Generate First Insight"
            icon="pi pi-magic"
            onClick={generateCryptoInsights}
            disabled={!canRefresh}
          />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="p-4 border border-gray-200 rounded-lg bg-gray-50">
            <div className="flex justify-between items-start mb-2">
              <Chip
                label="AI-generated, general market commentary"
                className="bg-blue-100 text-blue-800"
              />
              <span className="text-xs text-gray-500">
                {formatTimeAgo(new Date(insight.generatedAt))}
              </span>
            </div>
            <p className="text-sm leading-relaxed whitespace-pre-line">
              {insight.content}
            </p>
            <p className="text-xs text-gray-500 mt-2 mb-0">
              The same daily commentary for every visitor; it does not analyse
              the assets you selected.
            </p>
          </div>
          <InsightDisclaimer />
        </div>
      )}

      {lastRefresh && (
        <div className="mt-4 pt-4 border-t border-gray-200">
          <p className="text-xs text-gray-500">
            Last updated: {formatTimeAgo(lastRefresh)}
          </p>
        </div>
      )}
    </Card>
  )
}

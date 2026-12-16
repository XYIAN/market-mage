'use client'

import { useMemo, useState } from 'react'
import { Card } from 'primereact/card'
import { Chart } from 'primereact/chart'
import { Dropdown } from 'primereact/dropdown'
import { Button } from 'primereact/button'
import { CryptoAsset } from '@/types/crypto'
import { SampleDataNotice } from '@/components/common'
import { formatPrice } from '@/utils/price'

interface CryptoInsightsProps {
  assets: CryptoAsset[]
}

export function CryptoInsights({ assets }: CryptoInsightsProps) {
  const [chosenAsset, setSelectedAsset] = useState<CryptoAsset | null>(null)
  const [chartType, setChartType] = useState('line')
  // Bumped by the refresh button to draw a new sample series.
  const [sampleRun, setSampleRun] = useState(0)

  // Default to the first asset until the user picks one.
  const selectedAsset =
    chosenAsset && assets.some((asset) => asset.id === chosenAsset.id)
      ? chosenAsset
      : (assets[0] ?? null)

  // Sample history (not real prices; the card says so): a deterministic
  // pseudo-random series around the current price, so rendering stays pure.
  const chartData = useMemo(() => {
    if (!selectedAsset) return {}

    const labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun']
    let seed =
      [...`${selectedAsset.symbol}:${chartType}:${sampleRun}`].reduce(
        (hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0,
        7
      ) || 1
    const next = () => {
      seed = (seed * 16807) % 2147483647
      return seed / 2147483647
    }
    const basePrice = selectedAsset.price
    const data = labels.map(() => basePrice * (1 + (next() - 0.5) * 0.2)) // ±10%

    return {
      labels,
      datasets: [
        {
          label: `${selectedAsset.symbol} Price`,
          data,
          borderColor: '#FF6B35',
          backgroundColor: 'rgba(255, 107, 53, 0.1)',
          tension: 0.4,
          fill: true,
        },
      ],
    }
  }, [selectedAsset, chartType, sampleRun])

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        display: true,
        position: 'top' as const,
      },
      tooltip: {
        mode: 'index' as const,
        intersect: false,
      },
    },
    scales: {
      y: {
        beginAtZero: false,
        grid: {
          color: 'rgba(255, 255, 255, 0.1)',
        },
        ticks: {
          color: '#ffffff',
        },
      },
      x: {
        grid: {
          color: 'rgba(255, 255, 255, 0.1)',
        },
        ticks: {
          color: '#ffffff',
        },
      },
    },
  }

  const chartTypes = [
    { label: 'Line Chart', value: 'line' },
    { label: 'Bar Chart', value: 'bar' },
    { label: 'Area Chart', value: 'line' }, // Using line with fill for area effect
  ]

  if (assets.length === 0) {
    return (
      <Card title="Crypto Insights" className="h-full">
        <div className="text-center py-8">
          <i className="pi pi-chart-line text-4xl text-gray-400 mb-4"></i>
          <p className="text-gray-500 mb-2">No crypto assets added</p>
          <p className="text-sm text-gray-400">
            Add some cryptocurrencies to view insights and charts
          </p>
        </div>
      </Card>
    )
  }

  return (
    <Card title="Crypto Insights" className="h-full">
      <div className="flex justify-between items-center mb-4">
        <div className="flex items-center gap-2">
          <h3 className="text-lg font-semibold">Market Analysis & Charts</h3>
          <SampleDataNotice what="chart and price-range values" />
        </div>
        <div className="flex items-center space-x-2">
          <Dropdown
            value={selectedAsset}
            options={assets}
            onChange={(e) => setSelectedAsset(e.value)}
            optionLabel="name"
            placeholder="Select Asset"
            className="w-48"
          />
          <Dropdown
            value={chartType}
            options={chartTypes}
            onChange={(e) => setChartType(e.value)}
            placeholder="Chart Type"
            className="w-32"
          />
          <Button
            icon="pi pi-refresh"
            onClick={() => setSampleRun((run) => run + 1)}
            className="p-button-sm"
            tooltip="Refresh Chart"
          />
        </div>
      </div>

      {selectedAsset && (
        <div className="space-y-4">
          <div className="bg-gray-800 rounded-lg p-4">
            <div className="flex justify-between items-center mb-4">
              <div>
                <h4 className="text-lg font-semibold">
                  {selectedAsset.name} ({selectedAsset.symbol})
                </h4>
                <p className="text-sm text-gray-400">
                  Current Price: ${formatPrice(selectedAsset.price)}
                </p>
              </div>
              <div className="text-right">
                <p
                  className={`text-lg font-bold ${
                    selectedAsset.change24h >= 0
                      ? 'text-green-400'
                      : 'text-red-400'
                  }`}
                >
                  {selectedAsset.change24h > 0 ? '+' : ''}
                  {selectedAsset.change24h.toFixed(2)}%
                </p>
                <p className="text-sm text-gray-400">24h Change</p>
              </div>
            </div>

            <div className="h-64">
              <Chart
                type={chartType as 'line' | 'bar'}
                data={chartData}
                options={chartOptions}
                className="w-full h-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-gray-800 rounded-lg p-4 text-center">
              <p className="text-sm text-gray-400">24h Traded Value</p>
              <p className="text-lg font-semibold">
                ${(selectedAsset.marketCap / 1e9).toFixed(2)}B
              </p>
            </div>
            <div className="bg-gray-800 rounded-lg p-4 text-center">
              <p className="text-sm text-gray-400">24h Volume</p>
              <p className="text-lg font-semibold">
                ${(selectedAsset.volume24h / 1e6).toFixed(2)}M
              </p>
            </div>
            <div className="bg-gray-800 rounded-lg p-4 text-center">
              <p className="text-sm text-gray-400">Price Range</p>
              <p className="text-lg font-semibold">
                ${formatPrice(selectedAsset.price * 0.9)} - $
                {formatPrice(selectedAsset.price * 1.1)}
              </p>
            </div>
          </div>
        </div>
      )}
    </Card>
  )
}

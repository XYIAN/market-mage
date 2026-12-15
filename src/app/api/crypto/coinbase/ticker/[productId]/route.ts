import { NextRequest, NextResponse } from 'next/server'

const PRODUCT_ID_PATTERN = /^[A-Z0-9]{2,10}-[A-Z0-9]{2,10}$/

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ productId: string }> }
) {
  try {
    const productId = (await params).productId.toUpperCase()
    // The id becomes part of the upstream path: accept only BASE-QUOTE.
    if (!PRODUCT_ID_PATTERN.test(productId)) {
      return NextResponse.json({ error: 'Invalid product id' }, { status: 400 })
    }
    const response = await fetch(
      `https://api.exchange.coinbase.com/products/${encodeURIComponent(productId)}/ticker`,
      {
        headers: {
          'User-Agent': 'Market-Mage/2.0.0',
        },
        signal: AbortSignal.timeout(8000),
      }
    )

    if (!response.ok) {
      throw new Error(`Coinbase API error: ${response.status}`)
    }

    const data = await response.json()
    return NextResponse.json(data)
  } catch (error) {
    console.error('Error fetching Coinbase ticker:', error)
    return NextResponse.json(
      { error: 'Failed to fetch Coinbase ticker' },
      { status: 500 }
    )
  }
}

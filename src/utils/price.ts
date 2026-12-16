/**
 * USD price formatting that keeps sub-dollar prices readable: $0.04429 must
 * not become "0.04". Prices of $1 or more get 2 decimals; smaller ones get up
 * to 4 significant digits.
 */

/** Plain string for data fields that other code parses back with parseFloat (no grouping). */
export function priceString(value: number): string {
  if (!Number.isFinite(value)) return '0'
  if (value === 0 || Math.abs(value) >= 1) return value.toFixed(2)
  return String(Number(value.toPrecision(4)))
}

/** Display string with thousands separators, without the currency sign. */
export function formatPrice(value: number): string {
  if (!Number.isFinite(value)) return '-'
  if (value === 0 || Math.abs(value) >= 1) {
    return value.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  }
  return value.toLocaleString('en-US', {
    minimumSignificantDigits: 2,
    maximumSignificantDigits: 4,
  })
}

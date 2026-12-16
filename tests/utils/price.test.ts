import { describe, expect, it } from 'vitest'
import { formatPrice, priceString } from '@/utils/price'

describe('priceString', () => {
  it.each([
    [44479.834, '44479.83'],
    [1, '1.00'],
    [0.04429, '0.04429'],
    [0.11998, '0.12'],
    [0.0000123456, '0.00001235'],
    [0, '0.00'],
  ])('%s -> %s', (value, expected) => {
    expect(priceString(value)).toBe(expected)
    // Data fields are parsed back with parseFloat, so no grouping separators.
    expect(parseFloat(priceString(value))).toBeCloseTo(value, 2)
  })
})

describe('formatPrice', () => {
  it.each([
    [44479.834, '44,479.83'],
    [5.526, '5.53'],
    [0.04429, '0.04429'],
    [0.5, '0.50'],
    [Number.NaN, '-'],
  ])('%s -> %s', (value, expected) => {
    expect(formatPrice(value)).toBe(expected)
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getProviderKey } from '@/lib/server/env'
import { clearProviderEnv } from '../helpers'

describe('getProviderKey', () => {
  beforeEach(clearProviderEnv)

  it('returns undefined when nothing is set', () => {
    expect(getProviderKey('FINNHUB_API_KEY')).toBeUndefined()
  })

  it('reads the server-only name', () => {
    vi.stubEnv('FINNHUB_API_KEY', '  abc123  ')
    expect(getProviderKey('FINNHUB_API_KEY')).toBe('abc123')
  })

  it('falls back to the old public-prefixed name', () => {
    vi.stubEnv('NEXT_PUBLIC_NEWS_API_KEY', 'legacy')
    expect(getProviderKey('NEWS_API_KEY')).toBe('legacy')
  })

  it('prefers the server-only name over the old one', () => {
    vi.stubEnv('POLYGON_API_KEY', 'new')
    vi.stubEnv('NEXT_PUBLIC_POLYGON_API_KEY', 'old')
    expect(getProviderKey('POLYGON_API_KEY')).toBe('new')
  })

  it('does not let a blank server-only value hide the old name', () => {
    vi.stubEnv('FINNHUB_API_KEY', '')
    vi.stubEnv('NEXT_PUBLIC_FINNHUB_API_KEY', 'legacy')
    expect(getProviderKey('FINNHUB_API_KEY')).toBe('legacy')

    vi.stubEnv('FINNHUB_API_KEY', '   ')
    expect(getProviderKey('FINNHUB_API_KEY')).toBe('legacy')
  })

  it('treats the "demo" placeholder as not configured', () => {
    vi.stubEnv('FINNHUB_API_KEY', 'demo')
    expect(getProviderKey('FINNHUB_API_KEY')).toBeUndefined()
  })
})

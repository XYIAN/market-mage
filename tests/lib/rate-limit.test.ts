import { describe, expect, it } from 'vitest'
import { createRateLimiter, getClientIp } from '@/lib/server/rate-limit'

describe('createRateLimiter', () => {
  it('allows up to the limit, then blocks with a retry hint', () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 10_000 })
    expect(limiter.check('a', 0)).toMatchObject({ allowed: true, remaining: 1 })
    expect(limiter.check('a', 1_000)).toMatchObject({ allowed: true, remaining: 0 })
    expect(limiter.check('a', 4_000)).toEqual({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 6,
    })
  })

  it('opens a new window after the old one ends', () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1_000 })
    expect(limiter.check('a', 0).allowed).toBe(true)
    expect(limiter.check('a', 500).allowed).toBe(false)
    expect(limiter.check('a', 1_000).allowed).toBe(true)
  })

  it('counts each key separately', () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1_000 })
    expect(limiter.check('a', 0).allowed).toBe(true)
    expect(limiter.check('b', 0).allowed).toBe(true)
  })

  it('stays bounded when many keys arrive', () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1_000, maxKeys: 2 })
    limiter.check('a', 0)
    limiter.check('b', 0)
    limiter.check('c', 0) // evicts the oldest live window ("a")
    expect(limiter.check('a', 1).allowed).toBe(true)
  })
})

describe('getClientIp', () => {
  const request = (headers: Record<string, string>) =>
    new Request('http://localhost/', { headers })

  it('uses the Netlify connection address and ignores x-forwarded-for', () => {
    expect(
      getClientIp(
        request({
          'x-nf-client-connection-ip': '203.0.113.7',
          'x-forwarded-for': '198.51.100.1',
        })
      )
    ).toBe('203.0.113.7')
  })

  it('never trusts a client-sent x-forwarded-for', () => {
    expect(getClientIp(request({ 'x-forwarded-for': '198.51.100.1, 10.0.0.1' }))).toBe(
      'unknown'
    )
    expect(
      getClientIp(request({ 'x-nf-client-connection-ip': ' ', 'x-forwarded-for': '198.51.100.1' }))
    ).toBe('unknown')
  })

  it('falls back to "unknown"', () => {
    expect(getClientIp(request({}))).toBe('unknown')
  })
})

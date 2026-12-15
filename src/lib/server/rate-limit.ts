import 'server-only'

/**
 * Fixed-window, in-memory rate limiter.
 *
 * Limitation: the counters live in one server instance. On serverless hosting
 * (Netlify Functions) every instance has its own counters and they reset on a
 * cold start, so this slows a single abusive client down but is not a global
 * limit. A shared store would be needed for that. Nothing that costs money
 * may rely on it: the AI route's bound is the claim in insight-store.ts.
 */

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}

export interface RateLimiter {
  check(key: string, now?: number): RateLimitResult
}

export function createRateLimiter(options: {
  limit: number
  windowMs: number
  maxKeys?: number
}): RateLimiter {
  const { limit, windowMs, maxKeys = 5000 } = options
  const windows = new Map<string, { count: number; resetAt: number }>()

  return {
    check(key, now = Date.now()) {
      let entry = windows.get(key)
      if (!entry || entry.resetAt <= now) {
        if (windows.size >= maxKeys) {
          for (const [k, v] of windows) {
            if (v.resetAt <= now) windows.delete(k)
          }
          // Still full of live windows: drop the oldest entry.
          if (windows.size >= maxKeys) {
            const oldest = windows.keys().next().value
            if (oldest !== undefined) windows.delete(oldest)
          }
        }
        entry = { count: 0, resetAt: now + windowMs }
        windows.set(key, entry)
      }

      entry.count += 1
      const allowed = entry.count <= limit
      return {
        allowed,
        remaining: Math.max(0, limit - entry.count),
        retryAfterSeconds: allowed
          ? 0
          : Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      }
    },
  }
}

/**
 * The client address used as the rate-limit key.
 *
 * Only `x-nf-client-connection-ip` is trusted: Netlify's edge sets it from the
 * real connection. `x-forwarded-for` is not used, because a client can send
 * any value in it and so pick a new bucket for every request. Where the
 * Netlify header is absent (local dev, other hosts) every caller shares one
 * bucket, which is strict but cannot be dodged.
 */
export function getClientIp(request: Request): string {
  const netlifyIp = request.headers.get('x-nf-client-connection-ip')?.trim()
  return netlifyIp || 'unknown'
}

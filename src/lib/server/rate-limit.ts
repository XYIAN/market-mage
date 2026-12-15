/**
 * Fixed-window, in-memory rate limiter.
 *
 * Limitation: the counters live in one server instance. On serverless hosting
 * (Netlify Functions) every instance has its own counters and they reset on a
 * cold start, so this slows a single abusive client down but is not a global
 * limit. A shared store would be needed for that.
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

/** Best available client address behind Netlify's proxy; "unknown" when absent. */
export function getClientIp(request: Request): string {
  const netlifyIp = request.headers.get('x-nf-client-connection-ip')
  if (netlifyIp) return netlifyIp.trim()
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) return forwarded.split(',')[0].trim()
  return 'unknown'
}

/**
 * Build a client-side id such as `dashboard-1765843200000`.
 *
 * Call it from event handlers only (save, toggle), never during render:
 * it reads the clock, so it returns a new value on every call.
 */
export function createTimestampId(prefix: string): string {
  return `${prefix}-${Date.now()}`
}

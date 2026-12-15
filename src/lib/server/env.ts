/**
 * Server-only access to provider API keys.
 *
 * Keys are read at request time from server-only variables (no public prefix),
 * so they are never inlined into the client bundle. For one release the old
 * public-prefixed name is still accepted as a fallback, so a deployment whose
 * environment has not been renamed yet keeps working. The fallback name is
 * built at runtime, which keeps the bundler from inlining its value anywhere.
 */

if (typeof window !== 'undefined') {
  throw new Error('src/lib/server/env.ts must not be imported in the browser')
}

export type ProviderKeyName =
  | 'FINNHUB_API_KEY'
  | 'POLYGON_API_KEY'
  | 'NEWS_API_KEY'

const LEGACY_PREFIX = ['NEXT', 'PUBLIC'].join('_') + '_'

/** Returns the key, or undefined when it is unset, blank or the old "demo" placeholder. */
export function getProviderKey(name: ProviderKeyName): string | undefined {
  const value = process.env[name] ?? process.env[`${LEGACY_PREFIX}${name}`]
  const trimmed = value?.trim()
  if (!trimmed || trimmed === 'demo') return undefined
  return trimmed
}

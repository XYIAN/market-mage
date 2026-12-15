import 'server-only'

/**
 * Server-only access to provider API keys.
 *
 * Keys are read at request time from server-only variables (no public prefix),
 * so they are never inlined into the client bundle. For one release the old
 * public-prefixed name is still accepted as a fallback, so a deployment whose
 * environment has not been renamed yet keeps working. The fallback name is
 * built at runtime, which keeps the bundler from inlining its value anywhere.
 */

export type ProviderKeyName =
  | 'FINNHUB_API_KEY'
  | 'POLYGON_API_KEY'
  | 'NEWS_API_KEY'

const LEGACY_PREFIX = ['NEXT', 'PUBLIC'].join('_') + '_'

/**
 * Returns the key, or undefined when it is unset, blank or the old "demo"
 * placeholder. A blank value under the new name does not hide a value under
 * the old name.
 */
export function getProviderKey(name: ProviderKeyName): string | undefined {
  for (const candidate of [name, `${LEGACY_PREFIX}${name}`]) {
    const value = process.env[candidate]?.trim()
    if (value && value !== 'demo') return value
  }
  return undefined
}

import { vi } from 'vitest'

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>

/** Replaces global fetch with a mock and returns it. No test touches the network. */
export function mockFetch(handler: Handler) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init)
  )
  vi.stubGlobal('fetch', mock)
  return mock
}

/** Removes every provider / OpenAI variable (new and old names) for a test. */
export function clearProviderEnv() {
  for (const name of [
    'FINNHUB_API_KEY',
    'POLYGON_API_KEY',
    'NEWS_API_KEY',
    'OPENAI_API_KEY',
    'OPENAI_MODEL',
    'OPENAI_BASE_URL',
    'OPENAI_REASONING_EFFORT',
  ]) {
    vi.stubEnv(name, '')
    vi.stubEnv(`NEXT_PUBLIC_${name}`, '')
  }
  // Tests run as a plain long-lived process with no Netlify Blobs environment.
  for (const name of [
    'NETLIFY_BLOBS_CONTEXT',
    'NETLIFY_FUNCTIONS_TOKEN',
    'AWS_LAMBDA_FUNCTION_NAME',
  ]) {
    vi.stubEnv(name, '')
  }
}

export function headerOf(init: RequestInit | undefined, name: string) {
  return new Headers(init?.headers).get(name)
}

type Hook = (key: string) => unknown

/**
 * In-memory stand-in for the @netlify/blobs store, with the two calls the app
 * uses: `get(key, { type: 'json' })` and `set(key, text, { onlyIfNew })`.
 * `onGet` / `onSet` run first and may throw, reject or never settle, to act
 * out a broken store. Share one instance between several freshly imported
 * routes to act out several function instances.
 */
export function fakeBlobStore(initial: Record<string, unknown> = {}) {
  const data = new Map<string, string>(
    Object.entries(initial).map(([key, value]) => [key, JSON.stringify(value)])
  )
  const fake = {
    onGet: undefined as Hook | undefined,
    onSet: undefined as Hook | undefined,
    /** Every write that was attempted: key and whether it was create-only. */
    writes: [] as { key: string; onlyIfNew: boolean }[],
    reads: [] as string[],
    put(key: string, value: unknown) {
      data.set(key, JSON.stringify(value))
    },
    read(key: string): unknown {
      const raw = data.get(key)
      return raw === undefined ? undefined : JSON.parse(raw)
    },
    store: {
      async get(key: string) {
        fake.reads.push(key)
        await fake.onGet?.(key)
        const raw = data.get(key)
        return raw === undefined ? null : JSON.parse(raw)
      },
      async set(key: string, value: string, options?: { onlyIfNew?: boolean }) {
        const onlyIfNew = Boolean(options?.onlyIfNew)
        fake.writes.push({ key, onlyIfNew })
        await fake.onSet?.(key)
        if (onlyIfNew && data.has(key)) return { modified: false }
        data.set(key, value)
        return { modified: true, etag: 'fake' }
      },
    },
  }
  return fake
}

export type FakeBlobStore = ReturnType<typeof fakeBlobStore>

/** A promise that never settles: a call that hangs. */
export const never = () => new Promise<never>(() => {})

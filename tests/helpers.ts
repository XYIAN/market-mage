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
  ]) {
    vi.stubEnv(name, '')
    vi.stubEnv(`NEXT_PUBLIC_${name}`, '')
  }
}

export function headerOf(init: RequestInit | undefined, name: string) {
  return new Headers(init?.headers).get(name)
}

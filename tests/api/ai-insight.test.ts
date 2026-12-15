import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearProviderEnv } from '../helpers'

/**
 * The OpenAI SDK is replaced by a fake for every test: nothing here can reach
 * the real API. Each test imports a fresh copy of the route so the in-memory
 * limiter, daily cache and attempt counter start empty.
 */
const create = vi.fn()

class FakeAPIError extends Error {
  status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.status = status
  }
}
class FakeTimeoutError extends FakeAPIError {}

const TEXT =
  'Markets are mixed today. Watch volume, keep positions small and stay diversified.'

async function loadRoute() {
  vi.resetModules()
  vi.doMock('openai', () => {
    class OpenAI {
      static APIError = FakeAPIError
      static APIConnectionTimeoutError = FakeTimeoutError
      responses = { create }
      constructor(public options: Record<string, unknown>) {
        constructed.push(options)
      }
    }
    return { default: OpenAI }
  })
  return import('@/app/api/ai-insight/route')
}

const constructed: Record<string, unknown>[] = []

const post = (ip = '203.0.113.1') =>
  new Request('http://localhost/api/ai-insight', {
    method: 'POST',
    headers: { 'x-forwarded-for': ip },
  })
const get = (ip = '203.0.113.1') =>
  new Request('http://localhost/api/ai-insight', {
    headers: { 'x-forwarded-for': ip },
  })

beforeEach(() => {
  clearProviderEnv()
  create.mockReset()
  constructed.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/ai-insight', () => {
  it('answers 503 with a clear message when no key is configured', async () => {
    const { POST } = await loadRoute()
    const response = await POST(post())
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'AI insights are not configured on this server',
    })
    expect(create).not.toHaveBeenCalled()
  })

  it('generates once, validates the shape and includes the disclaimer', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue({ output_text: `  ${TEXT}  ` })
    const { POST } = await loadRoute()

    const response = await POST(post())
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ insight: TEXT, cached: false })
    expect(body.disclaimer).toMatch(/^Not financial advice/)
    expect(Number.isNaN(Date.parse(body.generatedAt))).toBe(false)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('does not call OpenAI again for later requests the same day', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue({ output_text: TEXT })
    const { POST } = await loadRoute()

    const first = await (await POST(post('203.0.113.1'))).json()
    const second = await (await POST(post('203.0.113.2'))).json()
    const third = await (await POST(post('203.0.113.3'))).json()

    expect(create).toHaveBeenCalledTimes(1)
    expect(second).toMatchObject({ insight: first.insight, cached: true })
    expect(third.generatedAt).toBe(first.generatedAt)
  })

  it('shares one generation between concurrent requests', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    let release: (value: { output_text: string }) => void = () => {}
    create.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const { POST } = await loadRoute()

    const pending = [POST(post('203.0.113.1')), POST(post('203.0.113.2'))]
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    release({ output_text: TEXT })
    const responses = await Promise.all(pending)

    expect(responses.map((r) => r.status)).toEqual([200, 200])
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('uses OPENAI_MODEL when set, a default otherwise, with a timeout and no retries', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    vi.stubEnv('OPENAI_MODEL', 'my-model')
    create.mockResolvedValue({ output_text: TEXT })
    const { POST } = await loadRoute()
    await POST(post())

    expect(create.mock.calls[0][0]).toMatchObject({ model: 'my-model' })
    expect(constructed[0]).toMatchObject({ maxRetries: 0, timeout: 20_000 })

    vi.stubEnv('OPENAI_MODEL', '')
    const { DEFAULT_OPENAI_MODEL, getInsightModel } = await import('@/lib/server/insight')
    expect(getInsightModel()).toBe(DEFAULT_OPENAI_MODEL)
  })

  it('never tells the model to avoid disclaimers', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue({ output_text: TEXT })
    const { POST } = await loadRoute()
    await POST(post())

    const { instructions, input } = create.mock.calls[0][0]
    expect(`${instructions} ${input}`).not.toMatch(/avoid[^.]*disclaimer/i)
    expect(instructions).toMatch(/do not have access to live market data/i)
  })

  it('answers 502 when OpenAI fails, and stops calling it after three attempts', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockRejectedValue(new FakeAPIError('boom', 500))
    const { POST } = await loadRoute()

    const statuses: number[] = []
    for (let i = 0; i < 5; i++) {
      statuses.push((await POST(post(`203.0.113.${i}`))).status)
    }

    expect(statuses).toEqual([502, 502, 502, 503, 503])
    expect(create).toHaveBeenCalledTimes(3)
  })

  it('answers 504 on a timeout', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockRejectedValue(new FakeTimeoutError('timed out'))
    const { POST } = await loadRoute()
    const response = await POST(post())
    expect(response.status).toBe(504)
  })

  it('rejects an empty or too-short model answer instead of storing it', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue({ output_text: '   ' })
    const { POST, GET } = await loadRoute()

    expect((await POST(post())).status).toBe(502)
    expect((await GET(get())).status).toBe(404)
  })

  it('does not leak upstream error details to the client', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockRejectedValue(new FakeAPIError('Incorrect API key provided: test-key', 401))
    const { POST } = await loadRoute()
    const text = JSON.stringify(await (await POST(post())).json())
    expect(text).not.toContain('test-key')
    expect(text).toContain('Failed to generate AI insight')
  })

  it('rate-limits one address: 10 requests per window, then 429', async () => {
    const { POST } = await loadRoute()
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) statuses.push((await POST(post('198.51.100.9'))).status)

    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(503))
    expect(statuses.slice(10)).toEqual([429, 429])
    const blocked = await POST(post('198.51.100.9'))
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
  })
})

describe('GET /api/ai-insight', () => {
  it('answers 404 before anything was generated and never calls OpenAI', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    const { GET } = await loadRoute()
    const response = await GET(get())
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ insight: null })
    expect(create).not.toHaveBeenCalled()
  })

  it("returns today's insight once it exists", async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue({ output_text: TEXT })
    const { GET, POST } = await loadRoute()
    await POST(post())

    const response = await GET(get())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ insight: TEXT, cached: true })
    expect(response.headers.get('x-insight-store')).toBe('memory')
  })
})

describe('insight store on Netlify Blobs', () => {
  it('reads an insight another instance stored, without calling OpenAI', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    vi.resetModules()
    const today = new Date().toISOString().slice(0, 10)
    const blobs = new Map<string, unknown>([
      [today, { date: today, insight: TEXT, generatedAt: `${today}T06:00:00.000Z` }],
    ])
    vi.doMock('@netlify/blobs', () => ({
      getStore: () => ({
        get: async (key: string) => blobs.get(key) ?? null,
        setJSON: async (key: string, value: unknown) => void blobs.set(key, value),
      }),
    }))
    const { POST } = await loadRouteKeepingMocks()

    const response = await POST(post())

    expect(await response.json()).toMatchObject({ insight: TEXT, cached: true })
    expect(response.headers.get('x-insight-store')).toBe('blobs')
    expect(create).not.toHaveBeenCalled()
    vi.doUnmock('@netlify/blobs')
  })

  it('writes a new insight to the store', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    vi.resetModules()
    const blobs = new Map<string, unknown>()
    vi.doMock('@netlify/blobs', () => ({
      getStore: () => ({
        get: async (key: string) => blobs.get(key) ?? null,
        setJSON: async (key: string, value: unknown) => void blobs.set(key, value),
      }),
    }))
    create.mockResolvedValue({ output_text: TEXT })
    const { POST } = await loadRouteKeepingMocks()

    await POST(post())

    const today = new Date().toISOString().slice(0, 10)
    expect(blobs.get(today)).toMatchObject({ date: today, insight: TEXT })
    vi.doUnmock('@netlify/blobs')
  })
})

describe('insight store when Netlify Blobs misbehaves', () => {
  it('gives up on a hanging store after 2 s, serves from memory and stops asking', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    vi.resetModules()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const storeGet = vi.fn(() => new Promise(() => {})) // never settles
    const setJSON = vi.fn(() => new Promise(() => {}))
    vi.doMock('@netlify/blobs', () => ({ getStore: () => ({ get: storeGet, setJSON }) }))
    create.mockResolvedValue({ output_text: TEXT })
    const { GET, POST } = await loadRouteKeepingMocks()

    vi.useFakeTimers()
    try {
      const pending = GET(get())
      await vi.advanceTimersByTimeAsync(2_000)
      const first = await pending
      expect(first.status).toBe(404)
      expect(first.headers.get('x-insight-store')).toBe('memory')

      // Blobs is now skipped: these answer without waiting and without new store calls.
      const generated = await POST(post())
      expect(await generated.json()).toMatchObject({ insight: TEXT, cached: false })
      expect((await GET(get())).status).toBe(200)
      expect(storeGet).toHaveBeenCalledTimes(1)
      expect(setJSON).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      vi.doUnmock('@netlify/blobs')
    }
  })

  it('falls back to memory when the store rejects', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    vi.resetModules()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.doMock('@netlify/blobs', () => ({
      getStore: () => ({
        get: async () => {
          throw new Error('store down')
        },
        setJSON: async () => {
          throw new Error('store down')
        },
      }),
    }))
    create.mockResolvedValue({ output_text: TEXT })
    const { POST } = await loadRouteKeepingMocks()

    const response = await POST(post())

    expect(response.status).toBe(200)
    expect(response.headers.get('x-insight-store')).toBe('memory')
    expect(create).toHaveBeenCalledTimes(1)
    vi.doUnmock('@netlify/blobs')
  })
})

/** Like loadRoute, but without resetting the module registry (keeps a blobs mock). */
async function loadRouteKeepingMocks() {
  vi.doMock('openai', () => {
    class OpenAI {
      static APIError = FakeAPIError
      static APIConnectionTimeoutError = FakeTimeoutError
      responses = { create }
    }
    return { default: OpenAI }
  })
  return import('@/app/api/ai-insight/route')
}

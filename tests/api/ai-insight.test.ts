import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearProviderEnv,
  fakeBlobStore,
  mockFetch,
  never,
  REFUSED,
  type FakeBlobStore,
} from '../helpers'

/**
 * The OpenAI SDK is replaced by a fake for every test: nothing here can reach
 * the real API. `create` is the one upstream call, so its call count is the
 * number of OpenAI requests the code would have paid for.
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
const completed = (text = TEXT) => ({ status: 'completed', output_text: text })

const constructed: Record<string, unknown>[] = []

/**
 * Imports a fresh copy of the route: a new function instance with empty
 * memory. With `blobs` the instance uses that store, as on Netlify; several
 * instances given the same store share it. Without it the real client
 * library is used: with no Blobs environment that means process memory when
 * INSIGHT_STORE=memory is set (the default in this file, as in local dev) and
 * 503 otherwise.
 */
async function loadRoute(blobs?: FakeBlobStore) {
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
  if (blobs) vi.doMock('@netlify/blobs', () => ({ getStore: () => blobs.store }))
  else vi.doUnmock('@netlify/blobs')
  return import('@/app/api/ai-insight/route')
}

const URL = 'http://localhost/api/ai-insight'
const post = (ip = '203.0.113.1') =>
  new Request(URL, { method: 'POST', headers: { 'x-nf-client-connection-ip': ip } })
const get = (ip = '203.0.113.1') =>
  new Request(URL, { headers: { 'x-nf-client-connection-ip': ip } })

const today = () => new Date().toISOString().slice(0, 10)
const attemptKey = (n: number) => `${today()}.attempt-${n}`
const storedInsight = () => ({
  date: today(),
  insight: TEXT,
  generatedAt: `${today()}T06:00:00.000Z`,
})
const attempt = (n: number, status: string, ageMs = 0) => ({
  date: today(),
  attempt: n,
  status,
  claimedAt: new Date(Date.now() - ageMs).toISOString(),
  nonce: 'someone-else',
})

beforeEach(() => {
  clearProviderEnv()
  // Local-development mode unless a test hands the route a Blobs store.
  vi.stubEnv('INSIGHT_STORE', 'memory')
  create.mockReset()
  constructed.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.doUnmock('@netlify/blobs')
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
    create.mockResolvedValue(completed(`  ${TEXT}  `))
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
    create.mockResolvedValue(completed())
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
    let release: (value: unknown) => void = () => {}
    create.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const { POST } = await loadRoute()

    const pending = [POST(post('203.0.113.1')), POST(post('203.0.113.2'))]
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    release(completed())
    const responses = await Promise.all(pending)

    expect(responses.map((r) => r.status)).toEqual([200, 200])
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('uses OPENAI_MODEL when set, a default otherwise, with a timeout and no retries', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    vi.stubEnv('OPENAI_MODEL', 'my-model')
    create.mockResolvedValue(completed())
    const { POST } = await loadRoute()
    await POST(post())

    expect(create.mock.calls[0][0]).toMatchObject({ model: 'my-model' })
    // 15 s: under Netlify's 30 s function limit with room for the store calls.
    expect(constructed[0]).toMatchObject({ maxRetries: 0, timeout: 15_000 })

    vi.stubEnv('OPENAI_MODEL', '')
    const { DEFAULT_OPENAI_MODEL, getInsightModel } = await import('@/lib/server/insight')
    expect(getInsightModel()).toBe(DEFAULT_OPENAI_MODEL)
  })

  it('asks for low reasoning effort and leaves room for reasoning tokens', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue(completed())
    const { POST } = await loadRoute()
    await POST(post())

    expect(create.mock.calls[0][0]).toMatchObject({
      reasoning: { effort: 'low' },
      max_output_tokens: 2000,
    })
  })

  it('lets OPENAI_REASONING_EFFORT change the effort or switch the setting off', async () => {
    const { getReasoningEffort } = await import('@/lib/server/insight')
    vi.stubEnv('OPENAI_REASONING_EFFORT', 'Minimal')
    expect(getReasoningEffort()).toBe('minimal')
    vi.stubEnv('OPENAI_REASONING_EFFORT', 'nonsense')
    expect(getReasoningEffort()).toBe('low')

    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    vi.stubEnv('OPENAI_REASONING_EFFORT', 'off')
    create.mockResolvedValue(completed())
    const { POST } = await loadRoute()
    await POST(post())
    expect(create.mock.calls[0][0]).not.toHaveProperty('reasoning')
  })

  it('never tells the model to avoid disclaimers', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue(completed())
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
    create.mockResolvedValue(completed('   '))
    const { POST, GET } = await loadRoute()

    expect((await POST(post())).status).toBe(502)
    expect((await GET(get())).status).toBe(404)
  })

  it.each([
    ['incomplete', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }],
    ['failed', { status: 'failed' }],
    ['missing', {}],
  ])('rejects a response whose status is %s, even with usable text', async (_name, extra) => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue({ output_text: TEXT, ...extra })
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
})

describe('rate limit on /api/ai-insight', () => {
  it('allows one address 10 requests per window, then answers 429', async () => {
    const { POST } = await loadRoute()
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) statuses.push((await POST(post('198.51.100.9'))).status)

    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(503))
    expect(statuses.slice(10)).toEqual([429, 429])
    const blocked = await POST(post('198.51.100.9'))
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('keys on the Netlify address, whatever x-forwarded-for says', async () => {
    const { POST } = await loadRoute()
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) {
      const request = new Request(URL, {
        method: 'POST',
        headers: {
          'x-nf-client-connection-ip': '198.51.100.9',
          'x-forwarded-for': `10.0.${i}.1`,
        },
      })
      statuses.push((await POST(request)).status)
    }
    expect(statuses.slice(10)).toEqual([429, 429])
    // Another real address has its own allowance.
    expect((await POST(post('198.51.100.10'))).status).toBe(503)
  })

  it('puts callers without the Netlify header in one bucket, so a spoofed x-forwarded-for does not help', async () => {
    const { POST } = await loadRoute()
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) {
      const request = new Request(URL, {
        method: 'POST',
        headers: { 'x-forwarded-for': `10.0.${i}.1` },
      })
      statuses.push((await POST(request)).status)
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(503))
    expect(statuses.slice(10)).toEqual([429, 429])
  })
})

describe('an insight the instance already holds is served before the limiter', () => {
  it('answers many requests from one address without 429, and without store or OpenAI calls', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue(completed())
    const blobs = fakeBlobStore()
    const { POST, GET } = await loadRoute(blobs)
    expect((await POST(post('198.51.100.9'))).status).toBe(200)
    const reads = blobs.reads.length

    const statuses: number[] = []
    for (let i = 0; i < 15; i++) {
      statuses.push((await POST(post('198.51.100.9'))).status)
      statuses.push((await GET(get('198.51.100.9'))).status)
    }

    expect(statuses).toEqual(Array(30).fill(200))
    expect(create).toHaveBeenCalledTimes(1)
    expect(blobs.reads).toHaveLength(reads)
  })

  it('still limits requests that have to ask the store', async () => {
    const blobs = fakeBlobStore()
    const { GET } = await loadRoute(blobs)
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) statuses.push((await GET(get('198.51.100.9'))).status)
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(404))
    expect(statuses.slice(10)).toEqual([429, 429])
    expect(blobs.reads).toHaveLength(10)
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
    create.mockResolvedValue(completed())
    const { GET, POST } = await loadRoute()
    await POST(post())

    const response = await GET(get())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ insight: TEXT, cached: true })
    expect(response.headers.get('x-insight-store')).toBe('memory')
  })

  it.each([
    ['an empty generatedAt', { generatedAt: '' }],
    ['a non-string generatedAt', { generatedAt: 42 }],
    ['an empty insight', { insight: '' }],
    ["another day's date", { date: '2000-01-01' }],
  ])('treats a stored record with %s as missing, not as a 500', async (_name, broken) => {
    const blobs = fakeBlobStore({ [today()]: { ...storedInsight(), ...broken } })
    const { GET } = await loadRoute(blobs)
    const response = await GET(get())
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ insight: null })
  })
})

describe('shared store (Netlify Blobs): one generation per day for all instances', () => {
  beforeEach(() => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
  })

  it('reads an insight another instance stored, without calling OpenAI', async () => {
    const blobs = fakeBlobStore({ [today()]: storedInsight() })
    const { POST } = await loadRoute(blobs)

    const response = await POST(post())

    expect(await response.json()).toMatchObject({ insight: TEXT, cached: true })
    expect(response.headers.get('x-insight-store')).toBe('blobs')
    expect(create).not.toHaveBeenCalled()
    expect(blobs.writes).toEqual([])
  })

  it('claims the day with a create-only write before calling OpenAI, then stores the insight', async () => {
    const blobs = fakeBlobStore()
    create.mockImplementation(async () => {
      // By the time OpenAI is called, the claim is already in the store.
      expect(blobs.read(attemptKey(1))).toMatchObject({ status: 'generating' })
      return completed()
    })
    const { POST } = await loadRoute(blobs)

    expect((await POST(post())).status).toBe(200)

    expect(blobs.writes[0]).toEqual({ key: attemptKey(1), onlyIfNew: true })
    // insight, attempt-1, then attempt-1 again: the claim is read back.
    expect(blobs.reads).toEqual([today(), attemptKey(1), attemptKey(1)])
    expect(blobs.readConsistency.every((c) => c === 'strong')).toBe(true)
    expect(blobs.read(today())).toMatchObject({ date: today(), insight: TEXT })
    expect(blobs.read(attemptKey(1))).toMatchObject({ status: 'done' })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('lets only one of two instances generate; the other is told to come back', async () => {
    const blobs = fakeBlobStore()
    let release: (value: unknown) => void = () => {}
    create.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )

    const first = await loadRoute(blobs)
    const generating = first.POST(post('203.0.113.1'))
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))

    const second = await loadRoute(blobs)
    const waiting = await second.POST(post('203.0.113.2'))
    expect(waiting.status).toBe(503)
    expect((await waiting.json()).error).toMatch(/being generated/)
    expect(waiting.headers.get('retry-after')).toBe('15')

    release(completed())
    expect((await generating).status).toBe(200)

    const third = await loadRoute(blobs)
    const cached = await third.POST(post('203.0.113.3'))
    expect(await cached.json()).toMatchObject({ insight: TEXT, cached: true })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('does not generate when another instance wins the create-only write', async () => {
    const blobs = fakeBlobStore()
    // The key appears between this instance's read and its write.
    blobs.onSet = (key) => {
      if (key === attemptKey(1) && !blobs.read(key)) blobs.put(key, attempt(1, 'generating'))
    }
    const { POST } = await loadRoute(blobs)

    const response = await POST(post())

    expect(response.status).toBe(503)
    expect(create).not.toHaveBeenCalled()
  })

  it('counts attempts in the store: three failures across three instances, then no more calls', async () => {
    const blobs = fakeBlobStore()
    create.mockRejectedValue(new FakeAPIError('boom', 500))

    const statuses: number[] = []
    for (let instance = 0; instance < 5; instance++) {
      const { POST } = await loadRoute(blobs)
      statuses.push((await POST(post())).status)
    }

    expect(statuses).toEqual([502, 502, 502, 503, 503])
    expect(create).toHaveBeenCalledTimes(3)
    expect(blobs.read(attemptKey(3))).toMatchObject({ status: 'failed' })
    expect(blobs.read(`${today()}.attempt-4`)).toBeUndefined()
  })

  it('waits while a claim is fresh and takes over once it is abandoned', async () => {
    create.mockResolvedValue(completed())

    const fresh = fakeBlobStore({ [attemptKey(1)]: attempt(1, 'generating', 60_000) })
    expect((await (await loadRoute(fresh)).POST(post())).status).toBe(503)
    expect(create).not.toHaveBeenCalled()

    // After 90 s the instance that claimed it is presumed gone.
    const abandoned = fakeBlobStore({ [attemptKey(1)]: attempt(1, 'generating', 91_000) })
    expect((await (await loadRoute(abandoned)).POST(post())).status).toBe(200)
    expect(create).toHaveBeenCalledTimes(1)
    expect(abandoned.read(attemptKey(2))).toMatchObject({ status: 'done' })
  })

  it('does not reopen the day when all three attempts were abandoned', async () => {
    const blobs = fakeBlobStore({
      [attemptKey(1)]: attempt(1, 'generating', 600_000),
      [attemptKey(2)]: attempt(2, 'failed', 400_000),
      [attemptKey(3)]: attempt(3, 'generating', 200_000),
    })
    const { POST } = await loadRoute(blobs)

    const response = await POST(post())

    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('3600')
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    ['done but the insight is not visible yet', attempt(1, 'done', 600_000)],
    ['not readable', { hello: 'world' }],
    ['dated in a way that cannot be parsed', { ...attempt(1, 'generating'), claimedAt: 'x' }],
  ])('does not generate when the attempt record is %s', async (_name, record) => {
    const blobs = fakeBlobStore({ [attemptKey(1)]: record })
    const { POST } = await loadRoute(blobs)
    expect((await POST(post())).status).toBe(503)
    expect(create).not.toHaveBeenCalled()
  })

  it('keeps serving a generated insight from memory when storing it fails', async () => {
    const blobs = fakeBlobStore()
    blobs.onSet = (key) => {
      if (key === today()) throw new Error('store down')
    }
    create.mockResolvedValue(completed())
    const { POST, GET } = await loadRoute(blobs)

    expect((await POST(post())).status).toBe(200)
    expect(await (await POST(post())).json()).toMatchObject({ insight: TEXT, cached: true })
    expect((await GET(get())).status).toBe(200)
    expect(create).toHaveBeenCalledTimes(1)

    // A second instance sees a live claim and does not generate either.
    const second = await loadRoute(blobs)
    expect((await second.POST(post())).status).toBe(503)
    expect(create).toHaveBeenCalledTimes(1)
  })
})

describe('the store fails closed: no answer from the store, no OpenAI call', () => {
  beforeEach(() => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue(completed())
  })

  it("answers 503 when the read fails, even though today's insight exists", async () => {
    const blobs = fakeBlobStore({ [today()]: storedInsight() })
    blobs.onGet = () => {
      throw new Error('store answered 500')
    }
    const { POST, GET } = await loadRoute(blobs)

    const response = await POST(post())

    expect(response.status).toBe(503)
    expect(response.headers.get('x-insight-store')).toBe('unavailable')
    expect(response.headers.get('retry-after')).toBe('60')
    expect((await GET(get())).status).toBe(503)
    expect(create).not.toHaveBeenCalled()
    expect(blobs.writes).toEqual([])
  })

  it('gives up on a hanging read after 2 s with 503, then stops asking the store for a while', async () => {
    const blobs = fakeBlobStore({ [today()]: storedInsight() })
    blobs.onGet = never
    const { POST, GET } = await loadRoute(blobs)

    vi.useFakeTimers()
    try {
      const pending = POST(post())
      await vi.advanceTimersByTimeAsync(2_000)
      expect((await pending).status).toBe(503)

      // Answered at once, without another store call.
      expect((await POST(post())).status).toBe(503)
      expect((await GET(get())).status).toBe(503)
      expect(blobs.reads).toHaveLength(1)

      // Half a minute later the store is asked again, and works.
      blobs.onGet = undefined
      await vi.advanceTimersByTimeAsync(30_000)
      expect((await POST(post())).status).toBe(200)
    } finally {
      vi.useRealTimers()
    }
    expect(create).not.toHaveBeenCalled()
  })

  it('answers 503 on every new instance while reads fail, with zero OpenAI calls', async () => {
    const blobs = fakeBlobStore()
    blobs.onGet = () => {
      throw new Error('store answered 500')
    }
    for (let instance = 0; instance < 4; instance++) {
      const { POST } = await loadRoute(blobs)
      expect((await POST(post())).status).toBe(503)
    }
    expect(create).not.toHaveBeenCalled()
  })

  it('does not generate when the claim cannot be written (hang or error)', async () => {
    const hanging = fakeBlobStore()
    hanging.onSet = never
    const first = await loadRoute(hanging)
    vi.useFakeTimers()
    try {
      const pending = first.POST(post())
      await vi.advanceTimersByTimeAsync(2_000)
      expect((await pending).status).toBe(503)
    } finally {
      vi.useRealTimers()
    }

    const failing = fakeBlobStore()
    failing.onSet = () => {
      throw new Error('store answered 500')
    }
    for (let instance = 0; instance < 3; instance++) {
      const { POST } = await loadRoute(failing)
      expect((await POST(post())).status).toBe(503)
    }

    expect(create).not.toHaveBeenCalled()
  })

  it('uses process memory only with the explicit INSIGHT_STORE=memory opt-in', async () => {
    vi.stubEnv('INSIGHT_STORE', '')
    const withoutOptIn = await loadRoute()
    expect((await withoutOptIn.POST(post())).status).toBe(503)
    expect((await withoutOptIn.GET(get())).status).toBe(503)
    expect(create).not.toHaveBeenCalled()

    vi.stubEnv('INSIGHT_STORE', 'something-else')
    expect((await (await loadRoute()).POST(post())).status).toBe(503)
    expect(create).not.toHaveBeenCalled()

    vi.stubEnv('INSIGHT_STORE', 'memory')
    const withOptIn = await loadRoute()
    const response = await withOptIn.POST(post())
    expect(response.status).toBe(200)
    expect(response.headers.get('x-insight-store')).toBe('memory')
    expect(create).toHaveBeenCalledTimes(1)
  })
})

describe('a claim counts only when the instance reads its own record back', () => {
  beforeEach(() => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    create.mockResolvedValue(completed())
  })

  it('does not generate when the store refuses the claim write but the client reports success', async () => {
    // Reads work, writes are refused: e.g. a token without write permission.
    const blobs = fakeBlobStore()
    blobs.onSet = () => REFUSED

    for (let instance = 0; instance < 4; instance++) {
      const { POST } = await loadRoute(blobs)
      const response = await POST(post())
      expect(response.status).toBe(503)
      expect(response.headers.get('x-insight-store')).toBe('unavailable')
    }

    expect(create).not.toHaveBeenCalled()
  })

  it('does not generate when the record read back carries another nonce', async () => {
    const blobs = fakeBlobStore()
    // This instance read "no record" (stale), its write was refused, and the
    // record really in the store belongs to another instance.
    blobs.onSet = (key) => {
      blobs.put(key, attempt(1, 'generating'))
      return REFUSED
    }
    const { POST } = await loadRoute(blobs)

    const response = await POST(post())

    expect(response.status).toBe(503)
    expect((await response.json()).error).toMatch(/being generated/)
    expect(create).not.toHaveBeenCalled()
  })

  it('does not generate when the read-back hangs or fails', async () => {
    const hanging = fakeBlobStore()
    hanging.onGet = (key) => (hanging.writes.length > 0 && key === attemptKey(1) ? never() : undefined)
    const first = await loadRoute(hanging)
    vi.useFakeTimers()
    try {
      const pending = first.POST(post())
      await vi.advanceTimersByTimeAsync(2_000)
      expect((await pending).status).toBe(503)
    } finally {
      vi.useRealTimers()
    }

    const failing = fakeBlobStore()
    failing.onGet = (key) => {
      if (failing.writes.length > 0 && key === attemptKey(1)) throw new Error('store answered 500')
    }
    expect((await (await loadRoute(failing)).POST(post())).status).toBe(503)

    expect(create).not.toHaveBeenCalled()
  })

  it('does not generate on a record that lost its nonce', async () => {
    const blobs = fakeBlobStore()
    blobs.onSet = (key) => {
      blobs.put(key, { date: today(), attempt: 1, status: 'generating', claimedAt: new Date().toISOString() })
      return REFUSED
    }
    expect((await (await loadRoute(blobs)).POST(post())).status).toBe(503)
    expect(create).not.toHaveBeenCalled()
  })

  it('never starts more than three generations on one instance, even if the store forgets every attempt', async () => {
    const blobs = fakeBlobStore()
    create.mockRejectedValue(new FakeAPIError('boom', 500))
    // A store with amnesia: attempt records vanish before each new request.
    const forget = () => {
      for (const n of [1, 2, 3]) blobs.delete(attemptKey(n))
    }
    const { POST } = await loadRoute(blobs)

    const statuses: number[] = []
    for (let i = 0; i < 6; i++) {
      forget()
      statuses.push((await POST(post())).status)
    }

    expect(statuses).toEqual([502, 502, 502, 503, 503, 503])
    expect(create).toHaveBeenCalledTimes(3)
  })

  it('still stores a generated insight when the store was marked unavailable during generation', async () => {
    const blobs = fakeBlobStore()
    const { POST, GET } = await loadRoute(blobs)
    create.mockImplementation(async () => {
      // While OpenAI is answering, another request trips the store breaker.
      blobs.onGet = () => {
        throw new Error('store answered 500')
      }
      expect((await GET(get('203.0.113.50'))).status).toBe(503)
      blobs.onGet = undefined
      return completed()
    })

    expect((await POST(post())).status).toBe(200)

    expect(blobs.read(today())).toMatchObject({ insight: TEXT })
    expect(blobs.read(attemptKey(1))).toMatchObject({ status: 'done' })
  })
})

/**
 * The same checks one level lower: the real @netlify/blobs client against an
 * emulated Blobs HTTP endpoint, so the status codes are the ones the client
 * library actually has to deal with.
 */
describe('real Blobs client, emulated HTTP endpoint', () => {
  const EDGE = 'https://edge.blobs.test'
  const UNCACHED = 'https://uncached.blobs.test'

  function emulateBlobs(putStatus?: number) {
    const data = new Map<string, string>()
    const requests: { method: string; url: string; ifNoneMatch: string | null }[] = []
    mockFetch(async (url, init) => {
      const method = (init?.method ?? 'get').toUpperCase()
      const headers = new Headers(init?.headers)
      const key = decodeURIComponent(url.split('/').pop() ?? '')
      requests.push({ method, url, ifNoneMatch: headers.get('if-none-match') })
      if (method === 'GET') {
        const raw = data.get(key)
        return raw === undefined
          ? new Response(null, { status: 404 })
          : new Response(raw, { status: 200, headers: { etag: '"e"' } })
      }
      if (method === 'PUT') {
        if (putStatus) return new Response('refused', { status: putStatus })
        if (headers.get('if-none-match') === '*' && data.has(key)) {
          return new Response(null, { status: 412 })
        }
        data.set(key, String(init?.body))
        return new Response(null, { status: 200, headers: { etag: '"e"' } })
      }
      return new Response(null, { status: 405 })
    })
    return { data, requests }
  }

  beforeEach(() => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key')
    vi.stubEnv('INSIGHT_STORE', '')
    vi.stubEnv(
      'NETLIFY_BLOBS_CONTEXT',
      Buffer.from(
        JSON.stringify({
          edgeURL: EDGE,
          uncachedEdgeURL: UNCACHED,
          token: 'test-token',
          siteID: 'test-site',
        })
      ).toString('base64')
    )
    create.mockResolvedValue(completed())
  })

  it('healthy endpoint: one conditional claim, strong reads, one OpenAI call for three instances', async () => {
    const { data, requests } = emulateBlobs()

    const statuses: number[] = []
    for (let instance = 0; instance < 3; instance++) {
      const { POST } = await loadRoute()
      statuses.push((await POST(post())).status)
    }

    expect(statuses).toEqual([200, 200, 200])
    expect(create).toHaveBeenCalledTimes(1)
    const claim = requests.find((r) => r.method === 'PUT')
    expect(claim?.url).toContain(encodeURIComponent(attemptKey(1)).replace(/%2E/gi, '.'))
    expect(claim?.ifNoneMatch).toBe('*')
    // Every read went to the uncached endpoint: strong consistency.
    const reads = requests.filter((r) => r.method === 'GET')
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every((r) => r.url.startsWith(UNCACHED))).toBe(true)
    expect(JSON.parse(data.get(today()) ?? '{}')).toMatchObject({ insight: TEXT })
  })

  it.each([403, 400, 409])(
    'every PUT answered %i: 503 and zero OpenAI calls on four fresh instances',
    async (status) => {
      const { requests } = emulateBlobs(status)

      for (let instance = 0; instance < 4; instance++) {
        const { POST } = await loadRoute()
        expect((await POST(post())).status).toBe(503)
      }

      expect(requests.some((r) => r.method === 'PUT')).toBe(true)
      expect(create).not.toHaveBeenCalled()
    }
  )

  it('fails closed when the environment cannot do strong reads', async () => {
    vi.stubEnv(
      'NETLIFY_BLOBS_CONTEXT',
      Buffer.from(
        JSON.stringify({ edgeURL: EDGE, token: 'test-token', siteID: 'test-site' })
      ).toString('base64')
    )
    emulateBlobs()
    const { POST, GET } = await loadRoute()

    expect((await POST(post())).status).toBe(503)
    expect((await GET(get())).status).toBe(503)
    expect(create).not.toHaveBeenCalled()
  })
})

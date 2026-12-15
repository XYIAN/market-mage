import 'server-only'

import OpenAI from 'openai'
import { z } from 'zod'

/**
 * Default model when OPENAI_MODEL is not set. Taken from the examples in the
 * installed SDK's README; override it with OPENAI_MODEL to pick a cheaper or
 * newer one without a code change.
 */
export const DEFAULT_OPENAI_MODEL = 'gpt-6.2-sol'

/**
 * Netlify stops a function after 30 s. 15 s leaves room for the store calls
 * before and after, so a slow answer is not cut off mid-claim.
 */
const REQUEST_TIMEOUT_MS = 15_000

const INSTRUCTIONS = [
  'You write a short daily market commentary for a general audience, for educational purposes only.',
  'You do not have access to live market data: do not state current prices, index levels or news events as facts.',
  'Describe themes, risks and things worth watching in general terms.',
  'Do not tell the reader to buy, sell or hold any specific security, and do not predict prices.',
  'Write plain text without markdown, under 200 words.',
].join(' ')

const INPUT =
  "Write today's market commentary: common drivers of market sentiment, risks to keep in mind, and sensible habits for retail investors such as diversification and position sizing."

/** What the model must return: non-trivial text of a bounded size. */
const insightTextSchema = z.string().trim().min(40).max(2000)

export type InsightErrorKind = 'timeout' | 'upstream' | 'invalid'

export class InsightError extends Error {
  readonly kind: InsightErrorKind

  constructor(kind: InsightErrorKind, message: string) {
    super(message)
    this.name = 'InsightError'
    this.kind = kind
  }
}

export function isInsightConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim())
}

export function getInsightModel(): string {
  return process.env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL
}

/**
 * Calls OpenAI once (Responses API) and returns the validated insight text.
 * Throws InsightError on timeout, upstream failure or an unusable answer.
 */
export async function generateInsightText(): Promise<string> {
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    // The route already bounds attempts per day; do not multiply them here.
    maxRetries: 0,
    timeout: REQUEST_TIMEOUT_MS,
  })

  let outputText: string
  try {
    const response = await client.responses.create({
      model: getInsightModel(),
      instructions: INSTRUCTIONS,
      input: INPUT,
      max_output_tokens: 600,
    })
    outputText = response.output_text
  } catch (error) {
    if (error instanceof OpenAI.APIConnectionTimeoutError) {
      throw new InsightError('timeout', 'OpenAI request timed out')
    }
    if (error instanceof OpenAI.APIError) {
      throw new InsightError(
        'upstream',
        `OpenAI request failed${error.status ? ` with status ${error.status}` : ''}`
      )
    }
    throw new InsightError('upstream', 'OpenAI request failed')
  }

  const parsed = insightTextSchema.safeParse(outputText)
  if (!parsed.success) {
    throw new InsightError('invalid', 'OpenAI returned an unusable insight')
  }
  return parsed.data
}

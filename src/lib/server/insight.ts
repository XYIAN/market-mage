import 'server-only'

const SYSTEM_PROMPT =
  'You are a professional financial analyst providing daily trading insights. Be concise, actionable, and avoid making specific price predictions or financial advice disclaimers.'

const USER_PROMPT = `You are a financial analyst and trading expert. Provide a concise, actionable trading insight for today's market. Focus on:

1. Current market sentiment and key trends
2. Potential opportunities or risks to watch
3. Specific actionable advice for retail investors
4. Keep it under 200 words and make it engaging

Format your response as a clear, professional trading insight that would be valuable for daily trading decisions.`

export function isInsightConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim())
}

/** Calls OpenAI once and returns the insight text. Throws on any failure. */
export async function generateInsightText(): Promise<string> {
  const { default: OpenAI } = await import('openai')
  const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    // The route already bounds attempts per day; do not multiply them here.
    maxRetries: 0,
    // Netlify stops a function after 30 s. 15 s leaves room for the store
    // calls before and after, so a slow answer is not cut off mid-claim.
    timeout: 15_000,
  })

  const completion = await openai.chat.completions.create({
    model: 'gpt-3.5-turbo',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: USER_PROMPT },
    ],
    max_tokens: 300,
    temperature: 0.7,
  })

  const insight = completion.choices[0]?.message?.content?.trim()
  if (!insight) throw new Error('OpenAI returned an empty insight')
  return insight
}

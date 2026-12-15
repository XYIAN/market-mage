import { z } from 'zod'

/** Shown wherever an AI insight is rendered, and returned with every insight. */
export const INSIGHT_DISCLAIMER =
  'Not financial advice. This text is AI-generated for general information only, is not based on live market data and may be wrong. Do your own research before making any investment decision.'

/** Shape of a successful `/api/ai-insight` response. */
export const insightResponseSchema = z.object({
  insight: z.string().min(1),
  generatedAt: z.string().min(1),
  cached: z.boolean(),
  disclaimer: z.string().min(1),
})

export type InsightResponse = z.infer<typeof insightResponseSchema>

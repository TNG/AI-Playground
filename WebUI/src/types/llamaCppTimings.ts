import z from 'zod'

/** The `timings` object llama.cpp's server reports on a completion. */
const LlamaCppTimingsSchema = z.object({
  cache_n: z.number(),
  prompt_n: z.number(),
  prompt_ms: z.number(),
  prompt_per_token_ms: z.number(),
  prompt_per_second: z.number(),
  predicted_n: z.number(),
  predicted_ms: z.number(),
  predicted_per_token_ms: z.number(),
  predicted_per_second: z.number(),
})

export type LlamaCppTimings = z.infer<typeof LlamaCppTimingsSchema>

import type { Usage } from "@measuredintelligence/evals-core/schemas"
import { Effect, Option, Schema } from "effect"
import { buildUsage, FiniteCoerced, soft } from "./ingestNormalize.ts"

const TokenDetailsInput = Schema.Struct({
  cached_tokens: soft(FiniteCoerced)
})

const TokenDetailsOutput = Schema.Struct({
  reasoning_tokens: soft(FiniteCoerced)
})

export const LangfuseUsageDetails = Schema.Struct({
  input: soft(FiniteCoerced),
  input_tokens: soft(FiniteCoerced),
  prompt_tokens: soft(FiniteCoerced),
  cache_creation_input_tokens: soft(FiniteCoerced),
  input_cache_creation: soft(FiniteCoerced),
  cache_creation: soft(FiniteCoerced),
  output: soft(FiniteCoerced),
  output_tokens: soft(FiniteCoerced),
  completion_tokens: soft(FiniteCoerced),
  input_cache_read: soft(FiniteCoerced),
  cache_read_input_tokens: soft(FiniteCoerced),
  cached_input_tokens: soft(FiniteCoerced),
  input_cached_tokens: soft(FiniteCoerced),
  prompt_cached_tokens: soft(FiniteCoerced),
  prompt_tokens_details: soft(TokenDetailsInput),
  input_tokens_details: soft(TokenDetailsInput),
  output_reasoning: soft(FiniteCoerced),
  reasoning_tokens: soft(FiniteCoerced),
  reasoning: soft(FiniteCoerced),
  output_reasoning_tokens: soft(FiniteCoerced),
  completion_reasoning_tokens: soft(FiniteCoerced),
  completion_tokens_details: soft(TokenDetailsOutput),
  output_tokens_details: soft(TokenDetailsOutput)
})

export type LangfuseUsageDetails = typeof LangfuseUsageDetails.Type

export const usageFromLangfuseDetails = (
  details: LangfuseUsageDetails,
  cost: Option.Option<number>
): Option.Option<Usage.Usage> => {
  const hasExclusiveCacheKey = details.cache_read_input_tokens !== undefined ||
    details.cache_creation_input_tokens !== undefined ||
    details.input_cache_read !== undefined ||
    details.input_cache_creation !== undefined ||
    details.cache_creation !== undefined

  const inputIncludesCacheRead = details.input === undefined &&
    !hasExclusiveCacheKey &&
    (details.input_tokens === undefined
      ? details.prompt_tokens !== undefined
      : details.input_tokens_details?.cached_tokens !== undefined ||
        details.prompt_tokens_details?.cached_tokens !== undefined)

  const outputExcludesReasoning = details.output !== undefined

  const baseInput = Option.fromUndefinedOr(details.input ?? details.input_tokens ?? details.prompt_tokens)

  const cacheCreation = Option.fromUndefinedOr(
    details.cache_creation_input_tokens ?? details.input_cache_creation ?? details.cache_creation
  )

  const promptTokens = Option.match(baseInput, {
    onNone: () => cacheCreation,
    onSome: (input) => Option.some(input + Option.getOrElse(cacheCreation, () => 0))
  })

  const completionTokens = Option.fromUndefinedOr(details.output ?? details.output_tokens ?? details.completion_tokens)

  const cachedInputTokens = Option.fromUndefinedOr(
    details.input_cache_read ??
      details.cache_read_input_tokens ??
      details.cached_input_tokens ??
      details.input_cached_tokens ??
      details.prompt_cached_tokens ??
      details.prompt_tokens_details?.cached_tokens ??
      details.input_tokens_details?.cached_tokens
  )

  const reasoningTokens = Option.fromUndefinedOr(
    details.output_reasoning ??
      details.reasoning_tokens ??
      details.reasoning ??
      details.output_reasoning_tokens ??
      details.completion_reasoning_tokens ??
      details.completion_tokens_details?.reasoning_tokens ??
      details.output_tokens_details?.reasoning_tokens
  )

  return buildUsage({
    promptTokens,
    completionTokens,
    cachedInputTokens,
    reasoningTokens,
    cost,
    inputIncludesCacheRead,
    outputExcludesReasoning
  })
}

const NullableCostEntry = Schema.NullOr(FiniteCoerced).pipe(
  Schema.catchDecoding(() => Effect.succeedSome(null))
)

export const LangfuseCostDetails = Schema.Record(Schema.String, NullableCostEntry)

export type LangfuseCostDetails = typeof LangfuseCostDetails.Type

export const costFromLangfuseDetails = (details: LangfuseCostDetails): Option.Option<number> => {
  const entries = Object.entries(details)

  if (entries.length === 0) return Option.none()

  const total = details["total"]

  if (total !== undefined && total !== null && total >= 0) return Option.some(total)

  let sum = 0
  let count = 0

  for (const [key, value] of entries) {
    if (key === "total" || value === null || value < 0) continue
    sum += value
    count += 1
  }

  return count > 0 && Number.isFinite(sum) ? Option.some(sum) : Option.none()
}

import type { Usage } from "@measuredintelligence/evals-core/schemas"
import { Option, Schema, Struct } from "effect"
import * as Normalize from "./ingestNormalize.ts"

export const BraintrustSpanAttributes = Schema.Struct({
  type: Normalize.soft(Normalize.TrimmedNonEmpty)
})

export const BraintrustMetrics = Schema.Struct({
  prompt_tokens: Normalize.soft(Normalize.FiniteCoerced),
  input_tokens: Normalize.soft(Normalize.FiniteCoerced),
  completion_tokens: Normalize.soft(Normalize.FiniteCoerced),
  output_tokens: Normalize.soft(Normalize.FiniteCoerced),
  prompt_cached_tokens: Normalize.soft(Normalize.FiniteCoerced),
  cached_input_tokens: Normalize.soft(Normalize.FiniteCoerced),
  completion_reasoning_tokens: Normalize.soft(Normalize.FiniteCoerced),
  reasoning_tokens: Normalize.soft(Normalize.FiniteCoerced),
  estimated_cost: Normalize.soft(Normalize.FiniteCoerced),
  cost: Normalize.soft(Normalize.FiniteCoerced),
  time_to_first_token: Normalize.soft(Normalize.MillisFromSecondsCoerced),
  ttft: Normalize.soft(Normalize.MillisFromSecondsCoerced)
})

export type BraintrustMetrics = typeof BraintrustMetrics.Type

export const BraintrustMetadata = Normalize.SamplingInput.mapFields(
  Struct.assign({
    model: Normalize.soft(Normalize.TrimmedModelName),
    session_id: Normalize.soft(Normalize.TrimmedSessionId),
    user_id: Normalize.soft(Normalize.TrimmedEndUserId),
    finish_reason: Normalize.soft(Normalize.TrimmedNonEmpty),
    stop_reason: Normalize.soft(Normalize.TrimmedNonEmpty),
    tools: Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json)))
  })
)

export type BraintrustMetadata = typeof BraintrustMetadata.Type

export const usageFromBraintrustMetrics = (
  metrics: Option.Option<BraintrustMetrics>
): Option.Option<Usage.Usage> =>
  Option.flatMap(metrics, (m) =>
    Normalize.buildUsage({
      promptTokens: Option.fromUndefinedOr(m.prompt_tokens ?? m.input_tokens),
      completionTokens: Option.fromUndefinedOr(m.completion_tokens ?? m.output_tokens),
      cachedInputTokens: Option.fromUndefinedOr(m.prompt_cached_tokens ?? m.cached_input_tokens),
      reasoningTokens: Option.fromUndefinedOr(m.completion_reasoning_tokens ?? m.reasoning_tokens),
      cost: Option.fromUndefinedOr(m.estimated_cost ?? m.cost),
      inputIncludesCacheRead: true,
      outputExcludesReasoning: false
    }))

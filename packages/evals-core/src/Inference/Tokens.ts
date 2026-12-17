import { Schema } from "effect"
import { GenerationId } from "../Ids.ts"
import { TokenCount, type Tokens } from "../internal/tokenCounts.ts"
import type * as ChatCompletions from "./ChatCompletions.ts"
import type * as Messages from "./Messages.ts"

export { ShownCostUsd, TokenCount, Tokens } from "../internal/tokenCounts.ts"

const tokenCount = (count: number): TokenCount => TokenCount.make(Math.max(0, count))

export const tokensOf = (usage: ChatCompletions.Usage): Tokens => {
  const cacheRead = usage.prompt_tokens_details?.cached_tokens ?? 0
  const cacheWrite = usage.prompt_tokens_details?.cache_write_tokens ?? 0

  const cached = cacheRead + cacheWrite <= usage.prompt_tokens
    ? cacheRead + cacheWrite
    : Math.max(cacheRead, cacheWrite)

  return {
    input: tokenCount(usage.prompt_tokens - cached),
    output: tokenCount(usage.completion_tokens),
    cacheRead: tokenCount(cacheRead),
    cacheWrite: tokenCount(cacheWrite),
    cacheWriteHour: tokenCount(Math.min(usage.prompt_tokens_details?.cache_write_hour_tokens ?? 0, cacheWrite)),
    prompt: tokenCount(usage.prompt_tokens)
  }
}

export const messagesTokensOf = (usage: Messages.Usage): Tokens => {
  const cacheWrite = usage.cache_creation_input_tokens ?? tokenCount(0)

  return {
    input: usage.input_tokens,
    output: usage.output_tokens,
    cacheRead: usage.cache_read_input_tokens ?? tokenCount(0),
    cacheWrite,
    cacheWriteHour: tokenCount(Math.min(usage.cache_creation?.ephemeral_1h_input_tokens ?? 0, cacheWrite))
  }
}

export const CallId = Schema.NonEmptyString.pipe(Schema.brand("CallId")).annotate({ identifier: "CallId" })

export type CallId = typeof CallId.Type

export const ProviderCostUsd = Schema.Finite.pipe(Schema.brand("ProviderCostUsd")).annotate({
  identifier: "ProviderCostUsd"
})

export type ProviderCostUsd = typeof ProviderCostUsd.Type

export const ServedBy = Schema.NonEmptyString.pipe(Schema.brand("ServedBy")).annotate({ identifier: "ServedBy" })

export type ServedBy = typeof ServedBy.Type

export const Reported = Schema.Struct({
  providerCost: Schema.optional(ProviderCostUsd),
  generationId: Schema.optional(GenerationId),
  servedBy: Schema.optional(ServedBy)
}).annotate({ identifier: "TokensReported" })

export type Reported = typeof Reported.Type

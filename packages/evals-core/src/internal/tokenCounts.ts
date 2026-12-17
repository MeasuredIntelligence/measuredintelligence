import { Effect, Schema } from "effect"

export const TokenCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("TokenCount")).annotate({
  identifier: "TokenCount"
})

export type TokenCount = typeof TokenCount.Type

export const ShownCostUsd = Schema.Finite.pipe(Schema.brand("ShownCostUsd")).annotate({ identifier: "ShownCostUsd" })

export type ShownCostUsd = typeof ShownCostUsd.Type

export const Tokens = Schema.Struct({
  input: TokenCount,
  output: TokenCount,
  cacheRead: TokenCount,
  cacheWrite: TokenCount,
  cacheWriteHour: TokenCount.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  prompt: Schema.optional(TokenCount)
}).annotate({ identifier: "Tokens" })

export type Tokens = typeof Tokens.Type

import { Schema } from "effect"
import { Assistant } from "../internal/verifiersMessage.ts"
import { Usage } from "../internal/verifiersUsage.ts"

export const FinishReason = Schema.Literals(["stop", "length", "tool_calls"]).annotate({
  identifier: "FinishReason"
})

export type FinishReason = typeof FinishReason.Type

export const Response = Schema.Struct({
  id: Schema.String,
  created: Schema.Int,
  model: Schema.String,
  message: Assistant,
  finish_reason: Schema.NullOr(FinishReason),
  usage: Schema.optionalKey(Schema.NullOr(Usage))
}).annotate({ identifier: "VerifiersResponse" })

export type Response = typeof Response.Type

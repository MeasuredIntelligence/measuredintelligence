import { Schema } from "effect"
import { NodeId, TraceId } from "../Ids.ts"
import { CapabilityName, SamplingKey } from "../Inference/Capabilities.ts"
import * as Message from "../internal/verifiersMessage.ts"
import * as Tool from "../internal/verifiersTool.ts"
import * as Time from "../Time.ts"
import * as ModelCall from "../Verifiers/ModelCall.ts"

const loneSurrogate = /[\uD800-\uDFFF]/u

export const PromptText = Schema.String.check(
  Schema.makeFilter((text) =>
    !(text.includes("\u0000") || loneSurrogate.test(text)) ||
    "a prompt holds no NUL character and no lone surrogate"
  )
).pipe(Schema.brand("PromptText")).annotate({ identifier: "PromptText" })

export type PromptText = typeof PromptText.Type

export const Ref = Schema.Struct({
  traceId: TraceId,
  leafNodeId: NodeId
}).annotate({ identifier: "TaskRef" })

export type Ref = typeof Ref.Type

export const RecordedCall = Schema.Struct({
  call: ModelCall.ModelCall,
  firstTokenMs: Schema.optional(Time.Millis)
}).annotate({ identifier: "ReplayTaskRecordedCall" })

export type RecordedCall = typeof RecordedCall.Type

export const TurnKind = Schema.Literals(["tool_call", "text"]).annotate({ identifier: "ReplayTurnKind" })

export type TurnKind = typeof TurnKind.Type

export const Turn = Schema.Struct({
  kind: TurnKind,
  final: Schema.Boolean
}).annotate({ identifier: "ReplayTurn" })

export type Turn = typeof Turn.Type

export const MessageIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(
  Schema.brand("ReplayTaskMessageIndex")
).annotate({ identifier: "ReplayTaskMessageIndex" })

export type MessageIndex = typeof MessageIndex.Type

export const Conversation = Schema.Struct({
  system_prompt: Schema.optionalKey(Schema.String),
  messages: Schema.Array(Message.Message),
  tools: Schema.Array(Tool.Tool)
}).annotate({ identifier: "ReplayTurnConversation" })

export const Placement = Schema.Struct({
  placed: Schema.Literals(["replaced", "added"]),
  laterSystemKept: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("ReplayTaskLaterSystemKept")),
  partsDropped: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("ReplayTaskPartsDropped"))
}).annotate({ identifier: "ReplayTaskPlacement" })

export type Placement = typeof Placement.Type

export const NotSent = Schema.TaggedUnion({
  Unsupported: { capability: CapabilityName },
  Unreadable: { key: SamplingKey }
}).annotate({ identifier: "ReplayTaskNotSent" })

export type NotSent = typeof NotSent.Type

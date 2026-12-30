import { Ids as EvalsIds, Labels, Message, ReplayTurn, Time, Tool } from "@measuredintelligence/evals-core/schemas"
import { Record as Rec, Schema } from "effect"
import { ExternalSpanId, TraceKey } from "./Ids.ts"
import { sessionViaAttrKeys } from "./internal/sessionAttrs.ts"

export const SpanDialect = Schema.Literals([
  "gen_ai",
  "openinference",
  "vercel_ai",
  "langfuse",
  "braintrust",
  "openllmetry"
]).annotate({ identifier: "IngestSpanDialect" })

export type SpanDialect = typeof SpanDialect.Type

export const RowDialect = Schema.Literals([
  "braintrust_export",
  "langfuse_export"
]).annotate({ identifier: "IngestRowDialect" })

export type RowDialect = typeof RowDialect.Type

const IngestDialect = Schema.Literals([
  ...SpanDialect.literals,
  ...RowDialect.literals
]).annotate({ identifier: "IngestDialect" })

const zeroDropped = {
  not_llm_span: 0,
  missing_content: 0,
  malformed_messages: 0,
  unsupported_content: 0,
  malformed_tool_arguments: 0
} satisfies Record<string, number>

export const DropReason = Schema.Literals(Rec.keys(zeroDropped)).annotate({
  identifier: "IngestDropReason"
})

export type DropReason = typeof DropReason.Type

export const emptyDroppedCounts = (): Record<DropReason, number> => ({ ...zeroDropped })

const SessionVia = Schema.Literals(Rec.keys(sessionViaAttrKeys)).annotate({
  identifier: "IngestSessionVia"
})

export const Session = Schema.Struct({
  id: EvalsIds.SessionId,
  via: SessionVia
}).annotate({ identifier: "IngestSession" })

export type Session = typeof Session.Type

export const IngestedCall = Schema.Struct({
  externalSpanId: ExternalSpanId,
  traceKey: TraceKey,
  dialect: IngestDialect,
  messages: Schema.Array(Message.Message),
  reply: Schema.optional(Message.Assistant),
  tools: Schema.Array(Tool.Tool),
  toolsCaptured: Schema.Boolean,
  model: Schema.optional(EvalsIds.ModelName),
  recorded: ReplayTurn.RecordedCall,
  at: Time.EpochMillis,
  session: Schema.optional(Session),
  endUser: Schema.optional(EvalsIds.EndUserId),
  labels: Schema.optional(Labels.Labels)
}).annotate({ identifier: "IngestedCall" })

export type IngestedCall = typeof IngestedCall.Type

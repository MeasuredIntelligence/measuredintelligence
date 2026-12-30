import { Ids as EvalsIds } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"

const ZERO_TRACE_ID = "0".repeat(32)

const ZERO_SPAN_ID = "0".repeat(16)

export const TraceId = EvalsIds.Hex128.check(
  Schema.makeFilter((id) => id === ZERO_TRACE_ID ? "must not be all zeros" : undefined)
).pipe(
  Schema.brand("OtlpTraceId")
).annotate({ identifier: "OtlpTraceId" })

export type TraceId = typeof TraceId.Type

export const SpanId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{16}$/),
  Schema.makeFilter((id) => id === ZERO_SPAN_ID ? "must not be all zeros" : undefined)
).pipe(
  Schema.brand("OtlpSpanId")
).annotate({ identifier: "OtlpSpanId" })

export type SpanId = typeof SpanId.Type

const PartialSuccess = Schema.Struct({
  rejectedSpans: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  errorMessage: Schema.optional(Schema.String)
}).annotate({ identifier: "OtlpPartialSuccess" })

export const ExportReceipt = Schema.Struct({
  partialSuccess: Schema.optional(PartialSuccess)
}).annotate({ identifier: "OtlpExportReceipt" })

export type ExportReceipt = typeof ExportReceipt.Type

export const DecodeReason = Schema.Literals([
  "invalid_protobuf",
  "invalid_json",
  "invalid_id",
  "invalid_timestamp"
]).annotate({ identifier: "OtlpDecodeReason" })

export type DecodeReason = typeof DecodeReason.Type

export class DecodeError extends Schema.TaggedError<DecodeError>()("OtlpDecodeError", {
  reason: DecodeReason
}) {}

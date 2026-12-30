import { Schema } from "effect"

const EXTERNAL_SPAN_ID_MAX_LENGTH = 256

const TRACE_KEY_MAX_LENGTH = 256

export const ExternalSpanId = Schema.NonEmptyString.check(Schema.isMaxLength(EXTERNAL_SPAN_ID_MAX_LENGTH)).pipe(
  Schema.brand("ExternalSpanId")
).annotate({ identifier: "ExternalSpanId" })

export type ExternalSpanId = typeof ExternalSpanId.Type

export const TraceKey = Schema.NonEmptyString.check(Schema.isMaxLength(TRACE_KEY_MAX_LENGTH)).pipe(
  Schema.brand("TraceKey")
).annotate({ identifier: "TraceKey" })

export type TraceKey = typeof TraceKey.Type

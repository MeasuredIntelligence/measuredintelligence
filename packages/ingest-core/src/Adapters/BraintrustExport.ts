import { type ModelCall, Time, Wire } from "@measuredintelligence/evals-core/schemas"
import { Option, Predicate, Result, Schema, Struct } from "effect"
import { ExternalSpanId } from "../Ids.ts"
import type { Session } from "../IngestCall.ts"
import type { RowExtractor } from "../internal/adapter.ts"
import * as Normalize from "../internal/ingestNormalize.ts"

const TrimmedExternalSpanId = Schema.Trim.pipe(Schema.decodeTo(ExternalSpanId))

const SpanAttributes = Schema.Struct({
  type: Normalize.soft(Normalize.TrimmedNonEmpty)
})

const BraintrustMetrics = Schema.Struct({
  start: Normalize.soft(Normalize.FlexTimestamp),
  end: Normalize.soft(Normalize.FlexTimestamp),
  duration: Normalize.soft(Normalize.MillisFromSecondsCoerced),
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
  time_to_first_token: Normalize.soft(Normalize.MillisFromSecondsCoerced)
})

const BraintrustMetadata = Normalize.SamplingInput.mapFields(
  Struct.assign({
    model: Normalize.soft(Normalize.TrimmedModelName),
    tools: Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json))),
    session_id: Normalize.soft(Normalize.TrimmedSessionId),
    user_id: Normalize.soft(Normalize.TrimmedEndUserId),
    finish_reason: Normalize.soft(Normalize.TrimmedNonEmpty),
    stop_reason: Normalize.soft(Normalize.TrimmedNonEmpty)
  })
)

const BraintrustInputMeta = Normalize.SamplingInput.mapFields(
  Struct.assign({
    model: Normalize.soft(Normalize.TrimmedModelName)
  })
)

const ErrorStatusCode = Normalize.IntCoerced.check(Schema.isGreaterThanOrEqualTo(400))

const ErrorObject = Wire.loose({
  type: Normalize.soft(Normalize.TrimmedNonEmpty),
  name: Normalize.soft(Normalize.TrimmedNonEmpty),
  error_type: Normalize.soft(Normalize.TrimmedNonEmpty),
  message: Normalize.soft(Normalize.TrimmedNonEmpty),
  error: Normalize.soft(Normalize.TrimmedNonEmpty),
  status_code: Normalize.soft(ErrorStatusCode),
  status: Normalize.soft(ErrorStatusCode)
})

const BraintrustErrorEmpty = Schema.Union([
  Schema.Null,
  Schema.fromJsonString(Schema.Union([Schema.Null, Schema.Trim.pipe(Schema.decodeTo(Schema.Literal("")))]))
])

const BraintrustError = Schema.Union([
  BraintrustErrorEmpty,
  Normalize.jsonOrJsonString(ErrorObject),
  Schema.fromJsonString(Normalize.TrimmedNonEmpty),
  Normalize.TrimmedNonEmpty
])

const Row = Schema.Struct({
  id: Normalize.soft(TrimmedExternalSpanId),
  span_id: Normalize.soft(TrimmedExternalSpanId),
  root_span_id: Normalize.soft(Normalize.TrimmedNonEmpty),
  span_attributes: Normalize.soft(Normalize.jsonOrJsonString(SpanAttributes)),
  input: Normalize.soft(Normalize.ParquetJson),
  output: Normalize.soft(Normalize.ParquetJson),
  metrics: Normalize.soft(Normalize.jsonOrJsonString(BraintrustMetrics)),
  metadata: Normalize.soft(Normalize.jsonOrJsonString(BraintrustMetadata)),
  created: Normalize.soft(Normalize.FlexTimestamp),
  error: Normalize.soft(BraintrustError),
  tags: Normalize.soft(Normalize.StringArrayCoerced)
}).annotate({ identifier: "BraintrustExportRow" })

const decodeRow = Schema.decodeUnknownOption(Row)

const decodeInputMeta = Schema.decodeUnknownOption(BraintrustInputMeta)

const decodeEpochMillis = Schema.decodeUnknownOption(Time.EpochMillis)

const TRACEBACK_KEYS: ReadonlySet<string> = new Set(["traceback", "stack", "stacktrace"])

const EXTRACTED_ERROR_KEYS: ReadonlySet<string> = new Set([
  "type",
  "name",
  "error_type",
  "status_code",
  "status",
  "message",
  "error"
])

const stripTracebacks = (value: Schema.Json): Schema.Json => {
  if (Array.isArray(value)) return value.map(stripTracebacks)

  if (!Wire.isJsonObject(value)) return value

  const out: Record<string, Schema.Json> = {}

  for (const [key, entry] of Object.entries(value)) {
    if (TRACEBACK_KEYS.has(key.toLowerCase())) continue
    out[key] = stripTracebacks(entry)
  }

  return out
}

const fallbackErrorMessage = (value: typeof ErrorObject.Type): string => {
  const out: Record<string, Schema.Json> = {}

  for (const [key, entry] of Object.entries(value)) {
    if (
      entry === undefined ||
      TRACEBACK_KEYS.has(key.toLowerCase()) ||
      EXTRACTED_ERROR_KEYS.has(key)
    ) {
      continue
    }

    out[key] = stripTracebacks(entry)
  }

  return Object.keys(out).length > 0 ? Wire.canonicalJson(out) : ""
}

const parseError = (raw: Option.Option<typeof BraintrustError.Type>): Option.Option<ModelCall.Error> =>
  Option.flatMap(raw, (value) => {
    if (value === null) return Option.none()

    if (Predicate.isString(value)) {
      return value === "" ? Option.none() : Option.some({ type: "error", message: value })
    }

    const type = value.type ?? value.error_type ?? value.name ?? "error"
    const message = value.message ?? value.error ?? fallbackErrorMessage(value)
    const statusCode = value.status_code ?? value.status

    return Option.some(Wire.compact<ModelCall.Error>({
      type,
      message,
      status_code: statusCode
    }))
  })

const emptyInput: Normalize.ParsedVendorInput = { messages: [], tools: [], toolsCaptured: false }

export const extractRow: RowExtractor = (raw) => {
  const decoded = decodeRow(raw)

  if (Option.isNone(decoded)) return Result.fail("malformed_messages")

  const row = decoded.value
  const spanType = row.span_attributes?.type

  if (spanType === undefined || spanType.toLowerCase() !== "llm") return Result.fail("not_llm_span")

  const externalSpanId = Option.orElse(
    Option.fromUndefinedOr(row.span_id),
    () => Option.fromUndefinedOr(row.id)
  )

  if (Option.isNone(externalSpanId)) return Result.fail("not_llm_span")

  const traceKey = Normalize.normalizeTraceKey(row.root_span_id ?? externalSpanId.value)

  const inputResult = row.input !== undefined
    ? Normalize.parseVendorInput(row.input)
    : Result.succeed(emptyInput)

  if (Result.isFailure(inputResult)) return Result.fail(inputResult.failure)

  const { finishReason: rawFinishReason, reply } = row.output !== undefined
    ? Normalize.parseVendorOutput(row.output)
    : { finishReason: Option.none(), reply: Option.none() }

  if (inputResult.success.messages.length === 0 && Option.isNone(reply)) {
    return Result.fail("missing_content")
  }

  const metadataTools = row.metadata?.tools !== undefined ? Normalize.normalizeTools(row.metadata.tools) : []
  const tools = metadataTools.length > 0 ? metadataTools : inputResult.success.tools
  const toolsCaptured = row.metadata?.tools !== undefined || inputResult.success.toolsCaptured
  const error = parseError(Option.fromUndefinedOr(row.error))

  const finishReason = Normalize.normalizeFinishReason(
    Option.orElse(
      rawFinishReason,
      () => Option.fromUndefinedOr(row.metadata?.finish_reason ?? row.metadata?.stop_reason)
    ),
    reply,
    Option.isSome(error)
  )

  const inputMeta = Option.flatMap(Option.fromUndefinedOr(row.input), decodeInputMeta)

  const model = Option.orElse(
    Option.fromUndefinedOr(row.metadata?.model),
    () => Option.flatMap(inputMeta, (meta) => Option.fromUndefinedOr(meta.model))
  )

  const sampling = Option.orElse(
    Option.flatMap(Option.fromUndefinedOr(row.metadata), Normalize.samplingFromInput),
    () => Option.flatMap(inputMeta, Normalize.samplingFromInput)
  )

  const usage = Normalize.buildUsage({
    promptTokens: Option.fromUndefinedOr(row.metrics?.prompt_tokens ?? row.metrics?.input_tokens),
    completionTokens: Option.fromUndefinedOr(row.metrics?.completion_tokens ?? row.metrics?.output_tokens),
    cachedInputTokens: Option.fromUndefinedOr(row.metrics?.prompt_cached_tokens ?? row.metrics?.cached_input_tokens),
    reasoningTokens: Option.fromUndefinedOr(
      row.metrics?.completion_reasoning_tokens ?? row.metrics?.reasoning_tokens
    ),
    cost: Option.fromUndefinedOr(row.metrics?.estimated_cost ?? row.metrics?.cost),
    inputIncludesCacheRead: true,
    outputExcludesReasoning: false
  })

  const startMs = Option.orElse(Option.fromUndefinedOr(row.metrics?.start), () => Option.fromUndefinedOr(row.created))

  const endMs = Option.orElse(
    Option.fromUndefinedOr(row.metrics?.end),
    () =>
      Option.flatMap(
        Option.all([startMs, Option.fromUndefinedOr(row.metrics?.duration)]),
        ([start, duration]) => decodeEpochMillis(Math.round(start + duration))
      )
  )

  const timeSpan = Normalize.timeSpanFromEpochMillis(startMs, endMs)
  const at = Option.getOrElse(startMs, () => Time.EpochMillis.make(0))
  const firstTokenMs = Option.fromUndefinedOr(row.metrics?.time_to_first_token)

  const session = Option.map(
    Option.fromUndefinedOr(row.metadata?.session_id),
    (id): Session => ({ id, via: "session_id" })
  )

  const endUser = Option.fromUndefinedOr(row.metadata?.user_id)
  const labels = Normalize.mergeLabels({}, Normalize.tagEntries(row.tags ?? []))

  return Result.succeed(Normalize.buildExtractedCall({
    externalSpanId: externalSpanId.value,
    traceKey,
    messages: inputResult.success.messages,
    reply,
    tools,
    toolsCaptured,
    model,
    sampling,
    finishReason,
    usage,
    time: timeSpan,
    error,
    firstTokenMs,
    at,
    session,
    endUser,
    labels
  }))
}

import { type Time, type Usage, Wire } from "@measuredintelligence/evals-core/schemas"
import { Option, Result, Schema, Struct } from "effect"
import type { DropReason, Session } from "../IngestCall.ts"
import type { ExtractedCall, SpanAdapter, TraceContext, UnmatchedSpan } from "../internal/adapter.ts"
import * as Normalize from "../internal/ingestNormalize.ts"
import type * as Otlp from "../Otlp.ts"

const METADATA_PREFIX = "braintrust.metadata."

const METRICS_PREFIX = "braintrust.metrics."

const SpanAttributesObject = Schema.Struct({
  type: Normalize.soft(Normalize.TrimmedNonEmpty)
})

const BraintrustTypeAttrs = Schema.Struct({
  "braintrust.span_attributes.type": Normalize.soft(Normalize.TrimmedNonEmpty),
  "braintrust.span_attributes": Normalize.soft(Normalize.jsonOrJsonString(SpanAttributesObject))
})

const decodeBraintrustTypeAttrs = Schema.decodeUnknownOption(BraintrustTypeAttrs)

const BraintrustMetrics = Schema.Struct({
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

type BraintrustMetrics = typeof BraintrustMetrics.Type

const decodeBraintrustMetrics = Schema.decodeUnknownOption(BraintrustMetrics)

const BraintrustMetadata = Normalize.SamplingInput.mapFields(
  Struct.assign({
    model: Normalize.soft(Normalize.TrimmedModelName),
    session_id: Normalize.soft(Normalize.TrimmedSessionId),
    user_id: Normalize.soft(Normalize.TrimmedEndUserId),
    finish_reason: Normalize.soft(Normalize.TrimmedNonEmpty),
    stop_reason: Normalize.soft(Normalize.TrimmedNonEmpty),
    tools: Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json)))
  })
)

type BraintrustMetadata = typeof BraintrustMetadata.Type

const decodeBraintrustMetadata = Schema.decodeUnknownOption(BraintrustMetadata)

const BraintrustAttrs = Schema.Struct({
  "braintrust.span_attributes.type": Normalize.soft(Normalize.TrimmedNonEmpty),
  "braintrust.span_attributes": Normalize.soft(Normalize.jsonOrJsonString(SpanAttributesObject)),
  "braintrust.input_json": Normalize.soft(Normalize.ParquetJson),
  "braintrust.output_json": Normalize.soft(Normalize.ParquetJson),
  "braintrust.metadata": Normalize.soft(Normalize.jsonOrJsonString(Schema.JsonObject)),
  "braintrust.metrics": Normalize.soft(Normalize.jsonOrJsonString(Schema.JsonObject)),
  "gen_ai.response.model": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.request.model": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.response.finish_reasons": Normalize.soft(Normalize.StringArrayCoerced)
})

type BraintrustAttrs = typeof BraintrustAttrs.Type

const decodeBraintrustAttrs = Schema.decodeUnknownOption(BraintrustAttrs)

const hasPrefix = (attrs: Schema.JsonObject, prefix: string): boolean => {
  for (const key of Object.keys(attrs)) {
    if (key.startsWith(prefix)) return true
  }

  return false
}

const collectPrefixed = (attrs: Schema.JsonObject, prefix: string): Schema.JsonObject => {
  const out: Record<string, Schema.Json> = {}

  for (const [key, value] of Object.entries(attrs)) {
    if (!key.startsWith(prefix)) continue

    const subKey = key.slice(prefix.length)

    if (subKey !== "") out[subKey] = value
  }

  return out
}

const hasBraintrustContent = (attrs: Schema.JsonObject): boolean =>
  Object.hasOwn(attrs, "braintrust.input_json") || Object.hasOwn(attrs, "braintrust.output_json")

const isBraintrustLlmSpan = (decoded: BraintrustAttrs, attrs: Schema.JsonObject): boolean => {
  if (!hasBraintrustContent(attrs)) return false

  const kind = decoded["braintrust.span_attributes.type"] ?? decoded["braintrust.span_attributes"]?.type

  if (kind !== undefined) return kind.toLowerCase() === "llm"

  return Object.hasOwn(attrs, "braintrust.input_json") &&
    (
      Object.hasOwn(attrs, "braintrust.output_json") ||
      Object.hasOwn(attrs, "braintrust.metrics") ||
      Object.hasOwn(attrs, "braintrust.metadata") ||
      hasPrefix(attrs, METRICS_PREFIX) ||
      hasPrefix(attrs, METADATA_PREFIX)
    )
}

const parseMetadata = (decoded: BraintrustAttrs, attrs: Schema.JsonObject): BraintrustMetadata => {
  const nested = Option.getOrElse(
    Option.flatMap(Option.fromUndefinedOr(decoded["braintrust.metadata"]), decodeBraintrustMetadata),
    (): BraintrustMetadata => ({})
  )

  const flat = Option.getOrElse(
    decodeBraintrustMetadata(collectPrefixed(attrs, METADATA_PREFIX)),
    (): BraintrustMetadata => ({})
  )

  return { ...nested, ...Wire.compact<BraintrustMetadata>(flat) }
}

interface ParsedMetrics {
  readonly usage: Option.Option<Usage.Usage>
  readonly firstTokenMs: Option.Option<Time.Millis>
}

const parseMetrics = (decoded: BraintrustAttrs, attrs: Schema.JsonObject): ParsedMetrics => {
  const nested = Option.getOrElse(
    Option.flatMap(Option.fromUndefinedOr(decoded["braintrust.metrics"]), decodeBraintrustMetrics),
    (): BraintrustMetrics => ({})
  )

  const flat = Option.getOrElse(
    decodeBraintrustMetrics(collectPrefixed(attrs, METRICS_PREFIX)),
    (): BraintrustMetrics => ({})
  )

  const metrics: BraintrustMetrics = { ...nested, ...Wire.compact<BraintrustMetrics>(flat) }

  const promptTokens = Option.fromUndefinedOr(metrics.prompt_tokens ?? metrics.input_tokens)
  const completionTokens = Option.fromUndefinedOr(metrics.completion_tokens ?? metrics.output_tokens)
  const cachedInputTokens = Option.fromUndefinedOr(metrics.prompt_cached_tokens ?? metrics.cached_input_tokens)
  const reasoningTokens = Option.fromUndefinedOr(metrics.completion_reasoning_tokens ?? metrics.reasoning_tokens)
  const cost = Option.fromUndefinedOr(metrics.estimated_cost ?? metrics.cost)
  const firstTokenMs = Option.fromUndefinedOr(metrics.time_to_first_token ?? metrics.ttft)

  const usage = Normalize.buildUsage({
    promptTokens,
    completionTokens,
    cachedInputTokens,
    reasoningTokens,
    cost,
    inputIncludesCacheRead: true,
    outputExcludesReasoning: false
  })

  return { usage, firstTokenMs }
}

const extract = (
  span: Otlp.Span,
  attrs: Schema.JsonObject,
  context: TraceContext
): Option.Option<Result.Result<ExtractedCall, DropReason>> => {
  const decodedOpt = decodeBraintrustAttrs(attrs)

  if (Option.isNone(decodedOpt)) return Option.none()

  const decoded = decodedOpt.value

  if (!isBraintrustLlmSpan(decoded, attrs)) return Option.none()

  const rawInput = decoded["braintrust.input_json"]

  const parsedInput = rawInput !== undefined
    ? Normalize.parseVendorInput(rawInput)
    : Result.succeed({ messages: [], tools: [], toolsCaptured: false })

  if (Result.isFailure(parsedInput)) return Option.some(Result.fail(parsedInput.failure))

  const metadata = parseMetadata(decoded, attrs)
  const metaTools = metadata.tools
  const toolsCaptured = parsedInput.success.toolsCaptured || metaTools !== undefined

  const tools = parsedInput.success.toolsCaptured
    ? parsedInput.success.tools
    : metaTools !== undefined
    ? Normalize.normalizeTools(metaTools)
    : []

  const rawOutput = decoded["braintrust.output_json"]

  const { reply, finishReason: outputFinishReason } = rawOutput !== undefined
    ? Normalize.parseVendorOutput(rawOutput)
    : { reply: Option.none(), finishReason: Option.none() }

  if (parsedInput.success.messages.length === 0 && Option.isNone(reply)) {
    return Option.some(Result.fail("missing_content"))
  }

  const model = Option.fromUndefinedOr(
    metadata.model ?? decoded["gen_ai.response.model"] ?? decoded["gen_ai.request.model"]
  )

  const sampling = Normalize.samplingFromInput(metadata)
  const { usage, firstTokenMs } = parseMetrics(decoded, attrs)
  const error = Normalize.spanError(span, attrs)

  const time = Normalize.timeSpanFromNanos(
    Option.fromUndefinedOr(span.startTimeUnixNano),
    Option.fromUndefinedOr(span.endTimeUnixNano)
  )

  const rawFinishReason = Option.orElse(
    outputFinishReason,
    () =>
      Option.orElse(
        Normalize.firstNonEmptyString(Option.fromUndefinedOr(decoded["gen_ai.response.finish_reasons"])),
        () => Option.fromUndefinedOr(metadata.finish_reason ?? metadata.stop_reason)
      )
  )

  const finishReason = Normalize.normalizeFinishReason(rawFinishReason, reply, Option.isSome(error))

  const metaSession = Option.map(
    Option.fromUndefinedOr(metadata.session_id),
    (id): Session => ({ id, via: "session_id" })
  )

  const session = Option.orElse(context.session, () => metaSession)
  const endUser = Option.orElse(context.endUser, () => Option.fromUndefinedOr(metadata.user_id))

  return Option.some(Result.succeed(Normalize.buildExtractedCall({
    externalSpanId: Normalize.externalSpanIdOf(span),
    traceKey: context.traceKey,
    messages: parsedInput.success.messages,
    reply,
    tools,
    toolsCaptured,
    model,
    sampling,
    finishReason,
    usage,
    time,
    error,
    firstTokenMs,
    at: Normalize.spanAt(span),
    session,
    endUser,
    labels: context.labels
  })))
}

const classifyUnmatched = (attrs: Schema.JsonObject): Option.Option<UnmatchedSpan> =>
  Option.flatMap(decodeBraintrustTypeAttrs(attrs), (decoded) => {
    const kind = decoded["braintrust.span_attributes.type"] ?? decoded["braintrust.span_attributes"]?.type

    if (kind === undefined) return Option.none()

    return Option.some<UnmatchedSpan>(kind.toLowerCase() === "llm" ? "missing_content" : "not_llm_span")
  })

export const adapter: SpanAdapter = { extract, classifyUnmatched }

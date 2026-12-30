import { type ModelCall, type Sampling, Time, type Usage } from "@measuredintelligence/evals-core/schemas"
import { Option, Result, Schema } from "effect"
import type { DropReason, Session } from "../IngestCall.ts"
import {
  emptyContextContribution,
  type ExtractedCall,
  type SpanAdapter,
  type SpanContextContribution,
  type TraceContext,
  type UnmatchedSpan
} from "../internal/adapter.ts"
import * as Normalize from "../internal/ingestNormalize.ts"
import {
  costFromLangfuseDetails,
  LangfuseCostDetails,
  LangfuseUsageDetails,
  usageFromLangfuseDetails
} from "../internal/langfuse.ts"
import type * as Otlp from "../Otlp.ts"

const LangfuseContextAttrs = Schema.Struct({
  "langfuse.session.id": Normalize.soft(Normalize.TrimmedSessionId),
  "langfuse.user.id": Normalize.soft(Normalize.TrimmedEndUserId),
  "langfuse.trace.tags": Normalize.soft(Normalize.StringArrayCoerced)
})

const decodeLangfuseContextAttrs = Schema.decodeUnknownOption(LangfuseContextAttrs)

const LangfuseObservationType = Schema.Struct({
  "langfuse.observation.type": Normalize.TrimmedNonEmpty
})

const decodeObservationType = Schema.decodeUnknownOption(LangfuseObservationType)

const LangfuseAttrs = Schema.Struct({
  "langfuse.observation.type": Normalize.soft(Normalize.TrimmedNonEmpty),
  "langfuse.observation.input": Normalize.soft(Normalize.VendorJson),
  "langfuse.observation.output": Normalize.soft(Normalize.VendorJson),
  "langfuse.observation.model.name": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.response.model": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.request.model": Normalize.soft(Normalize.TrimmedModelName),
  "langfuse.observation.model.parameters": Normalize.soft(Normalize.jsonOrJsonString(Normalize.SamplingInput)),
  "langfuse.observation.usage_details": Normalize.soft(Normalize.jsonOrJsonString(LangfuseUsageDetails)),
  "langfuse.observation.cost_details": Normalize.soft(Normalize.jsonOrJsonString(LangfuseCostDetails)),
  "langfuse.observation.level": Normalize.soft(Normalize.TrimmedNonEmpty),
  "langfuse.observation.status_message": Normalize.soft(Schema.String),
  "gen_ai.usage.input_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.prompt_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.output_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.completion_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.cache_read.input_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.cache_read_input_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.reasoning.output_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.reasoning_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "langfuse.observation.completion_start_time": Normalize.soft(Normalize.jsonOrJsonString(Time.FromUtcString)),
  "gen_ai.response.finish_reasons": Normalize.soft(Normalize.StringArrayCoerced)
})

type LangfuseAttrs = typeof LangfuseAttrs.Type

const decodeLangfuseAttrs = Schema.decodeUnknownOption(LangfuseAttrs)

const hasLangfuseContent = (attrs: Schema.JsonObject): boolean =>
  Object.hasOwn(attrs, "langfuse.observation.input") || Object.hasOwn(attrs, "langfuse.observation.output")

const isLangfuseGeneration = (decoded: LangfuseAttrs, attrs: Schema.JsonObject): boolean => {
  if (!hasLangfuseContent(attrs)) return false

  const obsType = decoded["langfuse.observation.type"]

  if (obsType !== undefined) return obsType.toLowerCase() === "generation"

  return Object.hasOwn(attrs, "langfuse.observation.input") &&
    (Object.hasOwn(attrs, "langfuse.observation.model.name") || Object.hasOwn(attrs, "langfuse.observation.output"))
}

const parseUsage = (decoded: LangfuseAttrs): Option.Option<Usage.Usage> => {
  const cost = Option.flatMap(
    Option.fromUndefinedOr(decoded["langfuse.observation.cost_details"]),
    costFromLangfuseDetails
  )

  const fromDetails = Option.flatMap(
    Option.fromUndefinedOr(decoded["langfuse.observation.usage_details"]),
    (details) => usageFromLangfuseDetails(details, cost)
  )

  return Option.orElse(fromDetails, () =>
    Normalize.buildUsage({
      promptTokens: Option.fromUndefinedOr(
        decoded["gen_ai.usage.input_tokens"] ?? decoded["gen_ai.usage.prompt_tokens"]
      ),
      completionTokens: Option.fromUndefinedOr(
        decoded["gen_ai.usage.output_tokens"] ?? decoded["gen_ai.usage.completion_tokens"]
      ),
      cachedInputTokens: Option.fromUndefinedOr(
        decoded["gen_ai.usage.cache_read.input_tokens"] ?? decoded["gen_ai.usage.cache_read_input_tokens"]
      ),
      reasoningTokens: Option.fromUndefinedOr(
        decoded["gen_ai.usage.reasoning.output_tokens"] ?? decoded["gen_ai.usage.reasoning_tokens"]
      ),
      cost,
      inputIncludesCacheRead: true,
      outputExcludesReasoning: false
    }))
}

const parseSampling = (decoded: LangfuseAttrs): Option.Option<Sampling.Sampling> =>
  Option.flatMap(
    Option.fromUndefinedOr(decoded["langfuse.observation.model.parameters"]),
    Normalize.samplingFromInput
  )

const parseFirstTokenMs = (span: Otlp.Span, decoded: LangfuseAttrs): Option.Option<Time.Millis> =>
  Normalize.firstTokenMsFromInstants(
    Option.flatMap(Option.fromUndefinedOr(span.startTimeUnixNano), Normalize.decodeEpochMillisFromNanos),
    Option.fromUndefinedOr(decoded["langfuse.observation.completion_start_time"])
  )

const extract = (
  span: Otlp.Span,
  attrs: Schema.JsonObject,
  context: TraceContext
): Option.Option<Result.Result<ExtractedCall, DropReason>> => {
  const decodedOpt = decodeLangfuseAttrs(attrs)

  if (Option.isNone(decodedOpt)) return Option.none()

  const decoded = decodedOpt.value

  if (!isLangfuseGeneration(decoded, attrs)) return Option.none()

  const rawInput = decoded["langfuse.observation.input"]

  const parsedInput = rawInput !== undefined
    ? Normalize.parseVendorInput(rawInput)
    : Result.succeed({ messages: [], tools: [], toolsCaptured: false })

  if (Result.isFailure(parsedInput)) return Option.some(Result.fail(parsedInput.failure))

  const { messages, tools, toolsCaptured } = parsedInput.success
  const rawOutput = decoded["langfuse.observation.output"]

  const { reply, finishReason: outputFinishReason } = rawOutput !== undefined
    ? Normalize.parseVendorOutput(rawOutput)
    : { reply: Option.none(), finishReason: Option.none() }

  if (messages.length === 0 && Option.isNone(reply)) return Option.some(Result.fail("missing_content"))

  const model = Option.fromUndefinedOr(
    decoded["langfuse.observation.model.name"] ?? decoded["gen_ai.response.model"] ?? decoded["gen_ai.request.model"]
  )

  const sampling = parseSampling(decoded)
  const usage = parseUsage(decoded)

  const statusMessage = decoded["langfuse.observation.status_message"]

  const error = Option.orElse(
    Option.map(
      Normalize.spanError(span, attrs),
      (err): ModelCall.Error =>
        err.message === "" && statusMessage !== undefined && statusMessage !== ""
          ? { ...err, message: statusMessage }
          : err
    ),
    (): Option.Option<ModelCall.Error> =>
      decoded["langfuse.observation.level"]?.toUpperCase() === "ERROR"
        ? Option.some({ type: "error", message: statusMessage ?? "" })
        : Option.none()
  )

  const time = Normalize.timeSpanFromNanos(
    Option.fromUndefinedOr(span.startTimeUnixNano),
    Option.fromUndefinedOr(span.endTimeUnixNano)
  )

  const rawFinishReason = Option.orElse(
    Normalize.firstNonEmptyString(Option.fromUndefinedOr(decoded["gen_ai.response.finish_reasons"])),
    () => outputFinishReason
  )

  const finishReason = Normalize.normalizeFinishReason(rawFinishReason, reply, Option.isSome(error))
  const firstTokenMs = parseFirstTokenMs(span, decoded)

  return Option.some(Result.succeed(Normalize.buildExtractedCall({
    externalSpanId: Normalize.externalSpanIdOf(span),
    traceKey: context.traceKey,
    messages,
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
    session: context.session,
    endUser: context.endUser,
    labels: context.labels
  })))
}

const classifyUnmatched = (attrs: Schema.JsonObject): Option.Option<UnmatchedSpan> =>
  Option.map(
    decodeObservationType(attrs),
    (decoded): UnmatchedSpan =>
      decoded["langfuse.observation.type"].toLowerCase() === "generation" ? "missing_content" : "not_llm_span"
  )

const extractContext = (attrs: Schema.JsonObject): SpanContextContribution =>
  Option.match(decodeLangfuseContextAttrs(attrs), {
    onNone: () => emptyContextContribution,
    onSome: (decoded): SpanContextContribution => ({
      session: Option.map(
        Option.fromUndefinedOr(decoded["langfuse.session.id"]),
        (id): Session => ({ id, via: "langfuse.session_id" })
      ),
      endUser: Option.fromUndefinedOr(decoded["langfuse.user.id"]),
      labels: decoded["langfuse.trace.tags"] !== undefined
        ? Normalize.tagEntries(decoded["langfuse.trace.tags"])
        : []
    })
  })

export const adapter: SpanAdapter = { extract, classifyUnmatched, extractContext }

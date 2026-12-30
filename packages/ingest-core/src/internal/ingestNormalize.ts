import * as ChatCompletions from "@measuredintelligence/evals-core/Inference/ChatCompletions"
import * as Messages from "@measuredintelligence/evals-core/Inference/Messages"
import {
  Ids as EvalsIds,
  Labels,
  Message,
  ModelCall,
  ReplayTurn,
  type Response,
  Sampling,
  Time,
  Tool,
  Usage,
  Wire
} from "@measuredintelligence/evals-core/schemas"
import * as Anthropic from "@measuredintelligence/evals-core/Verifiers/Anthropic"
import * as Chat from "@measuredintelligence/evals-core/Verifiers/Chat"
import { Effect, Option, Predicate, Result, Schema, SchemaTransformation, Struct } from "effect"
import { ExternalSpanId, TraceKey } from "../Ids.ts"
import type { DropReason } from "../IngestCall.ts"
import * as Otlp from "../Otlp.ts"
import type { ExtractedCall } from "./adapter.ts"

const OTLP_ENDPOINT = "otlp"

const MAX_LABELS = 16

const encodeUtf8 = Schema.encodeSync(Wire.Utf8Bytes)

const hashTextHex128 = (text: string): string => {
  const bytes = encodeUtf8(text)
  const mask = 0xffffffffffffffffn
  let h1 = 0xcbf29ce484222325n
  let h2 = 0x84222325cbf29ce4n

  for (const byte of bytes) {
    const b = BigInt(byte)
    h1 = ((h1 ^ b) * 0x100000001b3n) & mask
    h2 = ((h2 ^ (b + 0x9dn)) * 0x100000001b3n) & mask
  }

  return h1.toString(16).padStart(16, "0") + h2.toString(16).padStart(16, "0")
}

export const soft = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)))

export const jsonOrJsonString = <S extends Schema.Top>(schema: S) =>
  Schema.Union([schema, Schema.fromJsonString(schema)])

export const TrimmedNonEmpty = Schema.Trim.check(Schema.isNonEmpty())

export const TrimmedModelName = Schema.Trim.pipe(Schema.decodeTo(EvalsIds.ModelName))

export const TrimmedSessionId = Schema.Trim.pipe(Schema.decodeTo(EvalsIds.SessionId))

export const TrimmedEndUserId = Schema.Trim.pipe(Schema.decodeTo(EvalsIds.EndUserId))

export const FiniteCoerced = Schema.Union([
  Schema.Finite,
  TrimmedNonEmpty.pipe(Schema.decodeTo(Schema.FiniteFromString))
])

export const IntCoerced = FiniteCoerced.check(Schema.isInt())

export const RoundedInt = FiniteCoerced.pipe(
  Schema.decodeTo(
    Schema.Int,
    SchemaTransformation.transform({
      decode: (n) => Math.round(n),
      encode: (n) => n
    })
  )
)

export const MillisFromSecondsCoerced = FiniteCoerced.pipe(Schema.decodeTo(Time.MillisFromSeconds))

const EpochNumber = FiniteCoerced.check(Schema.isGreaterThan(0)).pipe(
  Schema.decodeTo(
    Time.EpochMillis,
    SchemaTransformation.transform({
      decode: (value) =>
        Math.round(
          value >= 1e17
            ? value / 1_000_000
            : value >= 1e14
            ? value / 1_000
            : value >= 1e11
            ? value
            : value * 1_000
        ),
      encode: (ms) => ms
    })
  )
)

export const FlexTimestamp = Schema.Union([Time.FromUtcString, EpochNumber])

const FilteredStringArray = Schema.Array(Schema.Json).pipe(
  Schema.decodeTo(
    Schema.Array(Schema.String),
    SchemaTransformation.transform({
      decode: (items): ReadonlyArray<string> => items.filter(Predicate.isString),
      encode: (items) => items
    })
  )
)

const EmptyOnJsonNull = Schema.fromJsonString(Schema.Null).pipe(
  Schema.decodeTo(
    Schema.Array(Schema.String),
    SchemaTransformation.transform({
      decode: (): ReadonlyArray<string> => [],
      encode: () => null
    })
  )
)

const SingleNonJsonTag = TrimmedNonEmpty.check(
  Schema.makeFilter((text) =>
    text === "null" || text.startsWith("[") || text.startsWith("{") ? "must not be JSON literal" : undefined
  )
).pipe(
  Schema.decodeTo(
    Schema.Array(Schema.String),
    SchemaTransformation.transform({
      decode: (text): ReadonlyArray<string> => [text],
      encode: (items) => items[0] ?? ""
    })
  )
)

export const StringArrayCoerced = Schema.Union([
  jsonOrJsonString(FilteredStringArray),
  EmptyOnJsonNull,
  SingleNonJsonTag
])

const UnwrappedJsonValue = Schema.Union([
  Schema.Null,
  Schema.String,
  Schema.Array(Schema.Json),
  Schema.JsonObject
])

export const UnwrappedJson = Schema.Union([
  Schema.fromJsonString(UnwrappedJsonValue),
  Schema.Json
])

const StructuredJsonValue = Schema.Union([
  Schema.Array(Schema.Json),
  Schema.JsonObject
])

export const StructuredJson = Schema.Union([
  Schema.fromJsonString(StructuredJsonValue),
  Schema.Json
])

const decodeTraceKey = Schema.decodeUnknownOption(TraceKey)

export const decodeEpochMillisFromNanos = Schema.decodeUnknownOption(Time.EpochMillisFromNanos)

const decodeLabelKey = Schema.decodeUnknownOption(Labels.Key)

const decodeLabelValue = Schema.decodeUnknownOption(Labels.Value)

const decodeTool = Schema.decodeUnknownOption(Tool.Tool)

const decodeSampling = Schema.decodeUnknownOption(Sampling.Sampling)

const decodeAnthropicBlockList = Schema.decodeUnknownOption(Schema.Array(Messages.BlockParam))

export const externalSpanIdOf = (span: Otlp.Span): ExternalSpanId =>
  ExternalSpanId.make(`${span.traceId}:${span.spanId}`)

export const normalizeTraceKey = (raw: string): TraceKey => {
  const trimmed = raw.trim()
  const direct = decodeTraceKey(trimmed)

  if (Option.isSome(direct)) return direct.value

  return TraceKey.make(hashTextHex128(trimmed))
}

export const spanAt = (span: Otlp.Span): Time.EpochMillis =>
  Option.getOrElse(
    Option.orElse(
      Option.flatMap(Option.fromUndefinedOr(span.startTimeUnixNano), decodeEpochMillisFromNanos),
      () => Option.flatMap(Option.fromUndefinedOr(span.endTimeUnixNano), decodeEpochMillisFromNanos)
    ),
    () => Time.EpochMillis.make(0)
  )

const secondsFromNanos = (ns: bigint): Option.Option<number> => {
  if (ns <= 0n) return Option.none()

  const seconds = Number(ns / 1_000n) / 1_000_000

  return Number.isFinite(seconds) && seconds > 0 ? Option.some(seconds) : Option.none()
}

export const timeSpanFromNanos = (
  startNs: Option.Option<bigint>,
  endNs: Option.Option<bigint>
): Option.Option<ModelCall.TimeSpan> => {
  const start = Option.flatMap(startNs, secondsFromNanos)
  const end = Option.flatMap(endNs, secondsFromNanos)

  if (Option.isNone(start) && Option.isNone(end)) return Option.none()

  return Option.some(Wire.compact<ModelCall.TimeSpan>({
    start: Option.getOrUndefined(start),
    end: Option.getOrUndefined(end)
  }))
}

export const timeSpanFromEpochMillis = (
  startMs: Option.Option<Time.EpochMillis>,
  endMs: Option.Option<Time.EpochMillis>
): Option.Option<ModelCall.TimeSpan> => {
  const start = Option.filter(Option.map(startMs, (ms) => ms / 1000), (s) => s > 0)
  const end = Option.filter(Option.map(endMs, (ms) => ms / 1000), (s) => s > 0)

  if (Option.isNone(start) && Option.isNone(end)) return Option.none()

  return Option.some(Wire.compact<ModelCall.TimeSpan>({
    start: Option.getOrUndefined(start),
    end: Option.getOrUndefined(end)
  }))
}

export const firstTokenMsFromInstants = (
  startMs: Option.Option<Time.EpochMillis>,
  completionStartMs: Option.Option<Time.EpochMillis>
): Option.Option<Time.Millis> =>
  Option.isSome(startMs) && Option.isSome(completionStartMs)
    ? Option.some(Time.Millis.make(Math.max(0, completionStartMs.value - startMs.value)))
    : Option.none()

export const hasAssistantPayload = (assistant: Message.Assistant): boolean =>
  (assistant.content != null && assistant.content !== "") ||
  (assistant.reasoning_content != null && assistant.reasoning_content !== "") ||
  (assistant.tool_calls != null && assistant.tool_calls.length > 0) ||
  assistant.provider_state != null

export const firstNonEmptyString = (items: Option.Option<ReadonlyArray<string>>): Option.Option<string> =>
  Option.flatMap(items, (list) => Option.fromUndefinedOr(list.find((item) => item.trim() !== "")))

export const tagEntries = (tags: ReadonlyArray<string>): ReadonlyArray<readonly [string, string]> =>
  tags.flatMap((raw): ReadonlyArray<readonly [string, string]> => {
    const trimmed = raw.trim()

    if (trimmed === "") return []

    const colon = trimmed.indexOf(":")

    return colon > 0 ? [[trimmed.slice(0, colon), trimmed.slice(colon + 1)]] : [[trimmed, ""]]
  })

export const mergeLabels = (
  base: Labels.Labels,
  entries: ReadonlyArray<readonly [string, string]>
): Labels.Labels => {
  const out: Record<Labels.Key, Labels.Value> = { ...base }
  let count = Object.keys(out).length

  for (const [rawKey, rawValue] of entries) {
    const key = decodeLabelKey(rawKey.trim().toLowerCase())
    const value = decodeLabelValue(rawValue.trim())

    if (Option.isSome(key) && Option.isSome(value)) {
      if (!(key.value in out)) {
        if (count >= MAX_LABELS) continue
        count += 1
      }

      out[key.value] = value.value
    }
  }

  return out
}

export const collectIndexed = (
  attrs: Schema.JsonObject,
  pattern: RegExp
): ReadonlyArray<Schema.JsonObject> => {
  const buckets = new Map<number, Array<readonly [string, Schema.Json]>>()

  for (const [key, value] of Object.entries(attrs)) {
    const match = pattern.exec(key)

    if (match === null) continue

    const rawIndex = match[1]
    const field = match[2]

    if (rawIndex === undefined || field === undefined) continue

    const index = Number(rawIndex)

    if (!Number.isSafeInteger(index) || index < 0) continue

    const entries = buckets.get(index)

    if (entries !== undefined) entries.push([field, value])
    else buckets.set(index, [[field, value]])
  }

  return [...buckets.entries()]
    .toSorted(([a], [b]) => a - b)
    .map(([, entries]) => Object.fromEntries(entries))
}

const SpanErrorAttrs = Schema.Struct({
  "error.type": soft(TrimmedNonEmpty),
  "exception.type": soft(TrimmedNonEmpty),
  "exception.message": soft(TrimmedNonEmpty),
  "http.response.status_code": soft(IntCoerced.check(Schema.isGreaterThanOrEqualTo(400))),
  "http.status_code": soft(IntCoerced.check(Schema.isGreaterThanOrEqualTo(400)))
})

const decodeSpanErrorAttrs = Schema.decodeUnknownOption(SpanErrorAttrs)

const ExceptionEventAttrs = Schema.Struct({
  "exception.type": soft(TrimmedNonEmpty),
  "exception.message": soft(TrimmedNonEmpty)
})

const decodeExceptionEventAttrs = Schema.decodeUnknownOption(ExceptionEventAttrs)

const firstExceptionEvent = (span: Otlp.Span): Option.Option<typeof ExceptionEventAttrs.Type> => {
  for (const event of span.events) {
    if (event.name !== "exception") continue

    const decoded = decodeExceptionEventAttrs(Otlp.attributesAsJson(event.attributes))

    if (
      Option.isSome(decoded) &&
      (decoded.value["exception.type"] !== undefined || decoded.value["exception.message"] !== undefined)
    ) {
      return decoded
    }
  }

  return Option.none()
}

export const spanError = (span: Otlp.Span, attrs: Schema.JsonObject): Option.Option<ModelCall.Error> => {
  if (span.status?.code !== "error") return Option.none()

  const decoded = Option.getOrElse(decodeSpanErrorAttrs(attrs), (): typeof SpanErrorAttrs.Type => ({}))
  const exceptionEvent = Option.getOrUndefined(firstExceptionEvent(span))
  const type = decoded["error.type"] ?? decoded["exception.type"] ?? exceptionEvent?.["exception.type"] ?? "error"

  const message = span.status.message !== undefined && span.status.message !== ""
    ? span.status.message
    : decoded["exception.message"] ?? exceptionEvent?.["exception.message"] ?? ""

  const statusCode = decoded["http.response.status_code"] ?? decoded["http.status_code"]

  return Option.some(Wire.compact<ModelCall.Error>({
    type,
    message,
    status_code: statusCode
  }))
}

export const collapseContent = (parts: ReadonlyArray<Message.ContentPart>): Message.Content => {
  if (parts.length === 0) return ""

  if (parts.length === 1 && parts[0]?.type === "text") return parts[0].text

  return parts
}

const VendorToolCallId = Schema.NullOr(Schema.String).pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform({
      decode: (value) => value ?? "",
      encode: (value) => value
    })
  )
)

const VendorToolCallArguments = Schema.Union([
  Schema.NullOr(Schema.String).pipe(
    Schema.decodeTo(
      Schema.String,
      SchemaTransformation.transform({
        decode: (value) => value === null || value.trim() === "" ? "{}" : value,
        encode: (value) => value
      })
    )
  ),
  Schema.flip(Schema.fromJsonString(Schema.JsonObject))
])

const decodeVendorToolCallArguments = Schema.decodeUnknownOption(VendorToolCallArguments)

export const normalizeToolArguments = (raw: Option.Option<Schema.Json>): Result.Result<string, "malformed"> => {
  if (Option.isNone(raw)) return Result.succeed("{}")

  return Option.match(decodeVendorToolCallArguments(raw.value), {
    onNone: () => Result.fail("malformed"),
    onSome: Result.succeed
  })
}

const ToolFields = Schema.Struct({
  type: soft(TrimmedNonEmpty),
  name: soft(TrimmedNonEmpty),
  description: soft(Schema.String),
  parameters: soft(Schema.JsonObject),
  inputSchema: soft(Schema.JsonObject),
  input_schema: soft(Schema.JsonObject),
  namespace: soft(TrimmedNonEmpty),
  strict: soft(Schema.Boolean)
})

const RawTool = ToolFields.mapFields(Struct.assign({ function: soft(ToolFields) }))

const decodeRawTool = Schema.decodeUnknownOption(RawTool)

export const normalizeTool = (raw: Schema.Json): Option.Option<Tool.Tool> =>
  Option.flatMap(decodeRawTool(raw), (entry) => {
    const inner = entry.function !== undefined && (entry.type === undefined || entry.type === "function")
      ? entry.function
      : entry

    const nameRaw = inner.name ?? entry.name

    if (nameRaw === undefined) return Option.none()

    const typeRaw = entry.type ?? inner.type
    const type = typeRaw !== undefined && typeRaw !== "custom" ? typeRaw : "function"

    return decodeTool(Wire.compact({
      type,
      name: Tool.Name.make(nameRaw),
      namespace: inner.namespace ?? entry.namespace,
      description: inner.description ?? entry.description ?? "",
      parameters: inner.parameters ?? inner.inputSchema ?? inner.input_schema ??
        entry.parameters ?? entry.inputSchema ?? entry.input_schema ?? {},
      strict: inner.strict ?? entry.strict
    }))
  })

export const normalizeTools = (raw: ReadonlyArray<Schema.Json>): ReadonlyArray<Tool.Tool> =>
  raw.flatMap((entry) => Option.toArray(normalizeTool(entry)))

const FINISH_REASON_MAP: ReadonlyMap<string, Response.FinishReason> = new Map([
  ["stop", "stop"],
  ["end_turn", "stop"],
  ["stop_sequence", "stop"],
  ["eos", "stop"],
  ["length", "length"],
  ["max_tokens", "length"],
  ["max_output_tokens", "length"],
  ["tool_call", "tool_calls"],
  ["tool_calls", "tool_calls"],
  ["tool-calls", "tool_calls"],
  ["tool_use", "tool_calls"],
  ["function_call", "tool_calls"]
])

export const normalizeFinishReason = (
  raw: Option.Option<string>,
  reply: Option.Option<Message.Assistant>,
  hasError: boolean
): Response.FinishReason | null => {
  const nonEmpty = Option.filter(raw, (value) => value.trim() !== "")

  if (Option.isSome(nonEmpty)) {
    return FINISH_REASON_MAP.get(nonEmpty.value.trim().toLowerCase()) ?? null
  }

  if (hasError || Option.isNone(reply)) return null

  const assistant = reply.value

  if (assistant.tool_calls != null && assistant.tool_calls.length > 0) return "tool_calls"

  if (assistant.content != null && assistant.content.trim() !== "") return "stop"

  return null
}

const safeTokenInt = (value: number): Option.Option<number> => {
  if (!Number.isFinite(value)) return Option.none()

  const rounded = Math.max(0, Math.round(value))

  return Number.isSafeInteger(rounded) ? Option.some(rounded) : Option.none()
}

export const buildUsage = (input: {
  readonly promptTokens: Option.Option<number>
  readonly completionTokens: Option.Option<number>
  readonly cachedInputTokens: Option.Option<number>
  readonly reasoningTokens: Option.Option<number>
  readonly cost: Option.Option<number>
  readonly inputIncludesCacheRead: boolean
  readonly outputExcludesReasoning: boolean
}): Option.Option<Usage.Usage> => {
  const rawPrompt = Option.flatMap(input.promptTokens, safeTokenInt)
  const rawCompletion = Option.flatMap(input.completionTokens, safeTokenInt)

  if (Option.isSome(input.promptTokens) && Option.isNone(rawPrompt)) return Option.none()

  if (Option.isSome(input.completionTokens) && Option.isNone(rawCompletion)) return Option.none()

  if (Option.isNone(rawPrompt) && Option.isNone(rawCompletion)) return Option.none()

  const cached = Option.flatMap(input.cachedInputTokens, safeTokenInt)
  const reasoning = Option.flatMap(input.reasoningTokens, safeTokenInt)
  const basePrompt = Option.getOrElse(rawPrompt, () => 0)
  const baseCompletion = Option.getOrElse(rawCompletion, () => 0)

  const promptTokens = input.inputIncludesCacheRead
    ? Math.max(0, basePrompt - Option.getOrElse(cached, () => 0))
    : basePrompt

  const completionTokens = input.outputExcludesReasoning
    ? baseCompletion + Option.getOrElse(reasoning, () => 0)
    : baseCompletion

  if (!Number.isSafeInteger(promptTokens) || !Number.isSafeInteger(completionTokens)) return Option.none()

  const cost = Option.filter(input.cost, (c) => Number.isFinite(c) && c >= 0)

  return Option.some(Wire.compact<Usage.Usage>({
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    cached_input_tokens: Option.getOrUndefined(cached),
    reasoning_tokens: Option.getOrUndefined(reasoning),
    cost: Option.getOrUndefined(cost)
  }))
}

const StopField = Schema.Union([
  jsonOrJsonString(Schema.Array(Schema.String)),
  TrimmedNonEmpty
])

const ReasoningEffortField = Schema.Struct({
  effort: soft(TrimmedNonEmpty)
})

const ResponseFormatOrChoice = Schema.Union([
  Schema.JsonObject,
  Schema.fromJsonString(Schema.Union([Schema.JsonObject, TrimmedNonEmpty])),
  TrimmedNonEmpty
])

export const SamplingInput = Schema.Struct({
  temperature: soft(FiniteCoerced),
  top_p: soft(FiniteCoerced),
  topP: soft(FiniteCoerced),
  top_k: soft(RoundedInt),
  topK: soft(RoundedInt),
  max_tokens: soft(RoundedInt),
  maxTokens: soft(RoundedInt),
  max_output_tokens: soft(RoundedInt),
  maxOutputTokens: soft(RoundedInt),
  max_completion_tokens: soft(RoundedInt),
  seed: soft(RoundedInt),
  presence_penalty: soft(FiniteCoerced),
  presencePenalty: soft(FiniteCoerced),
  frequency_penalty: soft(FiniteCoerced),
  frequencyPenalty: soft(FiniteCoerced),
  stop: soft(StopField),
  stop_sequences: soft(StopField),
  stopSequences: soft(StopField),
  reasoning_effort: soft(TrimmedNonEmpty),
  reasoningEffort: soft(TrimmedNonEmpty),
  reasoning: soft(jsonOrJsonString(ReasoningEffortField)),
  response_format: soft(ResponseFormatOrChoice),
  responseFormat: soft(ResponseFormatOrChoice),
  tool_choice: soft(ResponseFormatOrChoice),
  toolChoice: soft(ResponseFormatOrChoice),
  parallel_tool_calls: soft(Schema.Union([Schema.Boolean, Wire.BooleanText])),
  parallelToolCalls: soft(Schema.Union([Schema.Boolean, Wire.BooleanText]))
})

export type SamplingInput = typeof SamplingInput.Type

export const samplingFromInput = (input: SamplingInput): Option.Option<Sampling.Sampling> => {
  const rawStop = input.stop ?? input.stop_sequences ?? input.stopSequences

  const stop = rawStop !== undefined && (Array.isArray(rawStop) ? rawStop.length > 0 : rawStop !== "")
    ? rawStop
    : undefined

  const candidate = Wire.compact<Schema.JsonObject>({
    temperature: input.temperature,
    top_p: input.top_p ?? input.topP,
    top_k: input.top_k ?? input.topK,
    max_tokens: input.max_tokens ?? input.maxTokens ?? input.max_output_tokens ?? input.maxOutputTokens ??
      input.max_completion_tokens,
    seed: input.seed,
    presence_penalty: input.presence_penalty ?? input.presencePenalty,
    frequency_penalty: input.frequency_penalty ?? input.frequencyPenalty,
    stop,
    reasoning_effort: input.reasoning_effort ?? input.reasoningEffort ?? input.reasoning?.effort,
    response_format: input.response_format ?? input.responseFormat,
    tool_choice: input.tool_choice ?? input.toolChoice,
    parallel_tool_calls: input.parallel_tool_calls ?? input.parallelToolCalls
  })

  if (Object.keys(candidate).length === 0) return Option.none()

  return decodeSampling(candidate)
}

export const buildExtractedCall = (input: {
  readonly externalSpanId: ExternalSpanId
  readonly traceKey: TraceKey
  readonly messages: ReadonlyArray<Message.Message>
  readonly reply: Option.Option<Message.Assistant>
  readonly tools: ReadonlyArray<Tool.Tool>
  readonly toolsCaptured: boolean
  readonly model: Option.Option<EvalsIds.ModelName>
  readonly sampling: Option.Option<Sampling.Sampling>
  readonly finishReason: Response.FinishReason | null
  readonly usage: Option.Option<Usage.Usage>
  readonly time: Option.Option<ModelCall.TimeSpan>
  readonly error: Option.Option<ModelCall.Error>
  readonly firstTokenMs: Option.Option<Time.Millis>
  readonly at: Time.EpochMillis
  readonly session: Option.Option<EvalsIds.SessionId>
  readonly endUser: Option.Option<EvalsIds.EndUserId>
  readonly labels: Labels.Labels
}): ExtractedCall => {
  const call = Wire.compact<ModelCall.ModelCall>({
    model: Option.getOrUndefined(input.model),
    sampling: Option.getOrUndefined(input.sampling),
    endpoint: OTLP_ENDPOINT,
    finish_reason: input.finishReason,
    usage: Option.getOrUndefined(input.usage),
    time: Option.getOrUndefined(input.time),
    error: Option.getOrUndefined(input.error)
  })

  const firstTokenMs = Option.isSome(input.error) && Option.isNone(input.reply)
    ? Option.none()
    : input.firstTokenMs

  const recorded = Wire.compact<ReplayTurn.RecordedCall>({
    call,
    firstTokenMs: Option.getOrUndefined(firstTokenMs)
  })

  return Wire.compact<ExtractedCall>({
    externalSpanId: input.externalSpanId,
    traceKey: input.traceKey,
    messages: input.messages,
    reply: Option.getOrUndefined(input.reply),
    tools: input.tools,
    toolsCaptured: input.toolsCaptured,
    model: Option.getOrUndefined(input.model),
    recorded,
    at: input.at,
    session: Option.getOrUndefined(input.session),
    endUser: Option.getOrUndefined(input.endUser),
    labels: Object.keys(input.labels).length > 0 ? input.labels : undefined
  })
}

const ANTHROPIC_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "tool_use",
  "tool_result",
  "thinking",
  "redacted_thinking",
  "server_tool_use",
  "web_search_tool_result",
  "document"
])

const isAnthropicMessageList = (items: ReadonlyArray<Schema.Json>): boolean =>
  items.some((item) => {
    if (!Wire.isJsonObject(item) || !Array.isArray(item["content"])) return false

    return item["content"].some((part) =>
      Wire.isJsonObject(part) &&
      Predicate.isString(part["type"]) &&
      ANTHROPIC_BLOCK_TYPES.has(part["type"])
    )
  })

const AnthropicInputMessage = Schema.Struct({
  role: Schema.Literals(["system", "developer", "user", "assistant"]),
  content: Schema.Union([Schema.String, Schema.Array(Schema.Json)])
})

const decodeAnthropicInputMessage = Schema.decodeUnknownOption(AnthropicInputMessage)

export const normalizeDataUri = (raw: string): Option.Option<string> => {
  const trimmed = raw.trim()

  if (!/^data:/i.test(trimmed)) return Option.none()

  const comma = trimmed.indexOf(",")

  if (comma === -1 || trimmed.slice(comma + 1).trim() === "") return Option.none()

  return Option.some(`data:${trimmed.slice(5)}`)
}

const normalizeImageUrl = (value: Schema.Json): Option.Option<string> => {
  if (!Predicate.isString(value)) return Option.none()

  const trimmed = value.trim()

  if (/^data:/i.test(trimmed)) return normalizeDataUri(trimmed)

  if (/^http:\/\//i.test(trimmed)) {
    return trimmed.length > 7 ? Option.some(`http://${trimmed.slice(7)}`) : Option.none()
  }

  if (/^https:\/\//i.test(trimmed)) {
    return trimmed.length > 8 ? Option.some(`https://${trimmed.slice(8)}`) : Option.none()
  }

  return Option.none()
}

const normalizeAnthropicImageBlock = (
  block: Schema.JsonObject
): Result.Result<Message.ContentPart, DropReason> => {
  const source = block["source"]

  if (!Wire.isJsonObject(source)) return Result.fail("unsupported_content")

  if (source["type"] === "url") {
    const url = source["url"]

    if (url === undefined) return Result.fail("unsupported_content")

    return Option.match(normalizeImageUrl(url), {
      onNone: () => Result.fail("unsupported_content"),
      onSome: (normalized) => Result.succeed({ type: "image_url", image_url: { url: normalized } })
    })
  }

  if (source["type"] === "base64") {
    const mediaType = source["media_type"]
    const data = source["data"]

    if (!Predicate.isString(mediaType) || mediaType.trim() === "") return Result.fail("unsupported_content")

    if (!Predicate.isString(data) || data.trim() === "") return Result.fail("unsupported_content")

    return Result.succeed({
      type: "image_url",
      image_url: { url: `data:${mediaType.trim()};base64,${data.trim()}` }
    })
  }

  return Result.fail("unsupported_content")
}

const normalizeOpenAiImageUrl = (
  imageUrl: Option.Option<Schema.Json>
): Result.Result<string, DropReason> => {
  if (Option.isNone(imageUrl)) return Result.fail("unsupported_content")

  const raw = imageUrl.value

  if (Predicate.isString(raw)) {
    return Option.match(normalizeImageUrl(raw), {
      onNone: () => Result.fail("unsupported_content"),
      onSome: Result.succeed
    })
  }

  if (Wire.isJsonObject(raw)) {
    const url = raw["url"]

    if (url === undefined) return Result.fail("unsupported_content")

    return Option.match(normalizeImageUrl(url), {
      onNone: () => Result.fail("unsupported_content"),
      onSome: Result.succeed
    })
  }

  return Result.fail("unsupported_content")
}

const normalizeContentBlocks = (
  parts: ReadonlyArray<Schema.Json>
): Result.Result<ReadonlyArray<Message.ContentPart>, DropReason> => {
  const out: Array<Message.ContentPart> = []

  for (const part of parts) {
    if (!Wire.isJsonObject(part)) continue

    if (part["type"] === "text") {
      out.push({ type: "text", text: Predicate.isString(part["text"]) ? part["text"] : "" })
      continue
    }

    if (part["type"] === "image") {
      const normalized = normalizeAnthropicImageBlock(part)

      if (Result.isFailure(normalized)) return Result.fail(normalized.failure)

      out.push(normalized.success)
      continue
    }

    if (part["type"] === "image_url") {
      const normalized = normalizeOpenAiImageUrl(Option.fromUndefinedOr(part["image_url"]))

      if (Result.isFailure(normalized)) return Result.fail(normalized.failure)

      out.push({ type: "image_url", image_url: { url: normalized.success } })
    }
  }

  return Result.succeed(out)
}

const normalizeVendorContentParts = (
  parts: ReadonlyArray<Schema.Json>
): Result.Result<ReadonlyArray<Schema.Json>, DropReason> => {
  const out: Array<Schema.Json> = []

  for (const part of parts) {
    if (!Wire.isJsonObject(part)) {
      out.push(part)
      continue
    }

    if (part["type"] === "image") {
      const normalized = normalizeAnthropicImageBlock(part)

      if (Result.isFailure(normalized)) return Result.fail(normalized.failure)

      out.push(normalized.success)
      continue
    }

    if (part["type"] !== "image_url") {
      out.push(part)
      continue
    }

    const imageUrl = part["image_url"]
    const normalized = normalizeOpenAiImageUrl(Option.fromUndefinedOr(imageUrl))

    if (Result.isFailure(normalized)) return Result.fail(normalized.failure)

    out.push({
      ...part,
      image_url: Wire.isJsonObject(imageUrl)
        ? { ...imageUrl, url: normalized.success }
        : { url: normalized.success }
    })
  }

  return Result.succeed(out)
}

const parseSystemPrompt = (
  system: Option.Option<Schema.Json>
): Result.Result<Option.Option<Message.Message>, DropReason> => {
  if (Option.isNone(system)) return Result.succeed(Option.none())

  const sys = system.value

  if (Predicate.isString(sys)) {
    return Result.succeed(sys === "" ? Option.none() : Option.some({ role: "system", content: sys }))
  }

  if (Array.isArray(sys)) {
    const normalized = normalizeContentBlocks(sys)

    if (Result.isFailure(normalized)) return Result.fail(normalized.failure)

    const content = collapseContent(normalized.success)

    return Result.succeed(
      (Predicate.isString(content) ? content !== "" : content.length > 0)
        ? Option.some({ role: "system", content })
        : Option.none()
    )
  }

  return Result.succeed(Option.none())
}

const parseAnthropicMessagesArray = (
  items: ReadonlyArray<Schema.Json>,
  system: Option.Option<Schema.Json>
): Result.Result<ReadonlyArray<Message.Message>, DropReason> => {
  const out: Array<Message.Message> = []
  const sysMsg = parseSystemPrompt(system)

  if (Result.isFailure(sysMsg)) return Result.fail(sysMsg.failure)

  if (Option.isSome(sysMsg.success)) out.push(sysMsg.success.value)

  for (const item of items) {
    const decoded = decodeAnthropicInputMessage(item)

    if (Option.isNone(decoded)) return Result.fail("malformed_messages")

    const { content, role } = decoded.value

    if (role === "system" || role === "developer") {
      const parsed = parseSystemPrompt(Option.some(content))

      if (Result.isFailure(parsed)) return Result.fail(parsed.failure)

      if (Option.isSome(parsed.success)) out.push(parsed.success.value)
      continue
    }

    if (role === "assistant") {
      if (Predicate.isString(content)) {
        out.push({ role: "assistant", content })
        continue
      }

      const blocks = decodeAnthropicBlockList(content)

      if (Option.isNone(blocks)) return Result.fail("malformed_messages")

      const checked = normalizeContentBlocks(blocks.value)

      if (Result.isFailure(checked)) return Result.fail(checked.failure)

      out.push(Anthropic.assistantOf(blocks.value))
      continue
    }

    if (Predicate.isString(content)) {
      out.push({ role: "user", content })
      continue
    }

    const blocks = decodeAnthropicBlockList(content)

    if (Option.isNone(blocks)) return Result.fail("malformed_messages")

    const rest: Array<Schema.Json> = []

    for (const block of blocks.value) {
      if (block["type"] === "tool_result") {
        const resultContent = block["content"]

        const parsedContent: Result.Result<Message.Content, DropReason> =
          resultContent === undefined || resultContent === null
            ? Result.succeed("")
            : Predicate.isString(resultContent)
            ? Result.succeed(resultContent)
            : Array.isArray(resultContent)
            ? Result.map(normalizeContentBlocks(resultContent), collapseContent)
            : Result.succeed(JSON.stringify(resultContent))

        if (Result.isFailure(parsedContent)) return Result.fail(parsedContent.failure)

        if (Predicate.isString(block["tool_use_id"])) {
          out.push({
            role: "tool",
            tool_call_id: block["tool_use_id"],
            content: parsedContent.success
          })
        } else {
          rest.push(block)
        }
      } else {
        rest.push(block)
      }
    }

    if (rest.length > 0) {
      const normalized = normalizeContentBlocks(rest)

      if (Result.isFailure(normalized)) return Result.fail(normalized.failure)

      out.push({ role: "user", content: collapseContent(normalized.success) })
    }
  }

  return Result.succeed(out)
}

const VendorToolCallFunction = Wire.loose({
  name: TrimmedNonEmpty,
  arguments: VendorToolCallArguments.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("{}"))
  )
})

const VendorToolCallCustom = Wire.loose({
  name: TrimmedNonEmpty,
  input: VendorToolCallArguments.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("{}"))
  )
})

const CustomToolCallType = Schema.NullOr(Schema.Literals(["custom", ""])).pipe(
  Schema.decodeTo(
    Schema.Literal("custom"),
    SchemaTransformation.transform<"custom", "custom" | "" | null>({
      decode: () => "custom",
      encode: (value) => value
    })
  )
)

const FunctionToolCallType = Schema.NullOr(Schema.Literals(["function", ""])).pipe(
  Schema.decodeTo(
    Schema.Literal("function"),
    SchemaTransformation.transform<"function", "function" | "" | null>({
      decode: () => "function",
      encode: (value) => value
    })
  )
)

const VendorCustomToolCall = Wire.loose({
  id: VendorToolCallId.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  type: CustomToolCallType.pipe(Schema.withDecodingDefaultKey(Effect.succeed("custom"))),
  function: soft(Schema.Never),
  custom: VendorToolCallCustom
})

const VendorFunctionToolCall = Wire.loose({
  id: VendorToolCallId.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  type: FunctionToolCallType.pipe(Schema.withDecodingDefaultKey(Effect.succeed("function"))),
  function: VendorToolCallFunction
})

const VendorToolCall = Schema.Union([VendorCustomToolCall, VendorFunctionToolCall])

const VendorChatRole = Schema.Literals(["system", "developer", "user", "assistant", "tool"]).pipe(
  Schema.decodeTo(
    Message.Role,
    SchemaTransformation.transform({
      decode: (role) => role === "developer" ? "system" : role,
      encode: (role) => role
    })
  )
)

const VendorChatMessage = Wire.loose({
  role: VendorChatRole,
  content: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Array(Schema.Json)]))),
  tool_call_id: Schema.optionalKey(VendorToolCallId),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  tool_calls: Schema.optionalKey(Schema.NullOr(Schema.Array(VendorToolCall)))
})

const decodeVendorChatMessage = Schema.decodeUnknownOption(VendorChatMessage)

const decodeChatCompletionsMessage = Schema.decodeUnknownOption(ChatCompletions.Message)

const toChatCompletionsMessage = (
  msg: typeof VendorChatMessage.Type
): Option.Option<ChatCompletions.Message> => decodeChatCompletionsMessage(msg)

export const parseVendorMessageArray = (
  items: ReadonlyArray<Schema.Json>,
  system: Option.Option<Schema.Json>
): Result.Result<ReadonlyArray<Message.Message>, DropReason> => {
  if (isAnthropicMessageList(items)) return parseAnthropicMessagesArray(items, system)

  const out: Array<Message.Message> = []
  const sysMsg = parseSystemPrompt(system)

  if (Result.isFailure(sysMsg)) return Result.fail(sysMsg.failure)

  if (Option.isSome(sysMsg.success)) out.push(sysMsg.success.value)

  const toolNames = new Map<string, Tool.Name>()

  for (const item of items) {
    const vendorMsg = decodeVendorChatMessage(item)

    if (Option.isNone(vendorMsg)) return Result.fail("malformed_messages")

    let candidateMsg = vendorMsg.value

    if (Array.isArray(candidateMsg.content)) {
      const normalizedParts = normalizeVendorContentParts(candidateMsg.content)

      if (Result.isFailure(normalizedParts)) return Result.fail(normalizedParts.failure)

      candidateMsg = { ...candidateMsg, content: normalizedParts.success }
    }

    const decoded = toChatCompletionsMessage(candidateMsg)

    if (Option.isNone(decoded)) return Result.fail("malformed_messages")

    const parsed = Chat.parseMessage(decoded.value)

    const collapsed: Message.Message = parsed.role === "assistant"
      ? parsed
      : Array.isArray(parsed.content)
      ? { ...parsed, content: collapseContent(parsed.content) }
      : parsed

    let finalMessage = collapsed

    if (collapsed.role === "tool" && collapsed.name == null && collapsed.tool_call_id !== "") {
      const inferred = toolNames.get(collapsed.tool_call_id)

      if (inferred !== undefined) finalMessage = { ...collapsed, name: inferred }
    }

    if (finalMessage.role === "assistant") {
      for (const tc of finalMessage.tool_calls ?? []) {
        if (tc.id !== "") toolNames.set(tc.id, tc.name)
      }
    }

    out.push(finalMessage)
  }

  return Result.succeed(out)
}

const VendorInputEnvelope = Schema.Struct({
  messages: Schema.optionalKey(Schema.NullOr(jsonOrJsonString(Schema.Array(Schema.Json)))),
  system: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  prompt: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  role: Schema.optionalKey(Schema.String),
  tools: soft(jsonOrJsonString(Schema.Array(Schema.Json)))
})

const decodeVendorInputEnvelope = Schema.decodeUnknownOption(VendorInputEnvelope)

export interface ParsedVendorInput {
  readonly messages: ReadonlyArray<Message.Message>
  readonly tools: ReadonlyArray<Tool.Tool>
  readonly toolsCaptured: boolean
}

const emptyVendorInput: ParsedVendorInput = { messages: [], tools: [], toolsCaptured: false }

export const parseVendorInput = (raw: Schema.Json): Result.Result<ParsedVendorInput, DropReason> => {
  if (raw === null) return Result.succeed(emptyVendorInput)

  if (Predicate.isString(raw)) {
    return Result.succeed(
      raw.trim() === ""
        ? emptyVendorInput
        : { messages: [{ role: "user", content: raw }], tools: [], toolsCaptured: false }
    )
  }

  if (Array.isArray(raw)) {
    return Result.map(
      parseVendorMessageArray(raw, Option.none()),
      (messages) => ({ messages, tools: [], toolsCaptured: false })
    )
  }

  if (!Wire.isJsonObject(raw)) {
    return Result.succeed({ messages: [{ role: "user", content: String(raw) }], tools: [], toolsCaptured: false })
  }

  const envelope = decodeVendorInputEnvelope(raw)

  if (Option.isNone(envelope)) return Result.fail("malformed_messages")

  const env = envelope.value
  const toolsCaptured = env.tools !== undefined
  const tools = toolsCaptured ? normalizeTools(env.tools) : []
  const system = Option.fromNullishOr(env.system)

  if (env.messages !== undefined && env.messages !== null) {
    return Result.map(
      parseVendorMessageArray(env.messages, system),
      (messages) => ({ messages, tools, toolsCaptured })
    )
  }

  const hasPrompt = (Predicate.isString(env.prompt) && env.prompt !== "") || Array.isArray(env.prompt)

  if (env.role !== undefined) {
    const parsed = parseVendorMessageArray([raw], system)

    if (Result.isSuccess(parsed)) return Result.succeed({ messages: parsed.success, tools, toolsCaptured })

    if (parsed.failure === "unsupported_content" || !hasPrompt) return Result.fail(parsed.failure)
  }

  if (Predicate.isString(env.prompt) && env.prompt !== "") {
    const sysMsg = parseSystemPrompt(system)

    if (Result.isFailure(sysMsg)) return Result.fail(sysMsg.failure)

    const base = Option.toArray(sysMsg.success)

    return Result.succeed({
      messages: [...base, { role: "user", content: env.prompt }],
      tools,
      toolsCaptured
    })
  }

  if (Array.isArray(env.prompt)) {
    return Result.map(
      parseVendorMessageArray(env.prompt, system),
      (messages) => ({ messages, tools, toolsCaptured })
    )
  }

  if (Option.isSome(system)) {
    const sysMsg = parseSystemPrompt(system)

    if (Result.isFailure(sysMsg)) return Result.fail(sysMsg.failure)

    const base = Option.toArray(sysMsg.success)

    if (base.length > 0) return Result.succeed({ messages: base, tools, toolsCaptured })
  }

  return Result.succeed({ messages: [], tools, toolsCaptured })
}

export interface ParsedVendorOutput {
  readonly reply: Option.Option<Message.Assistant>
  readonly finishReason: Option.Option<string>
}

const emptyVendorOutput: ParsedVendorOutput = { reply: Option.none(), finishReason: Option.none() }

const VendorChoiceItem = Schema.Struct({
  message: soft(Schema.JsonObject),
  finish_reason: soft(TrimmedNonEmpty),
  stop_reason: soft(TrimmedNonEmpty)
})

const VendorOutputObject = Schema.Struct({
  type: soft(Schema.String),
  role: soft(Schema.String),
  content: Schema.optionalKey(Schema.Json),
  tool_calls: soft(Schema.Array(Schema.Json)),
  choices: soft(Schema.Array(VendorChoiceItem)),
  finish_reason: soft(TrimmedNonEmpty),
  stop_reason: soft(TrimmedNonEmpty)
})

const decodeVendorOutputObject = Schema.decodeUnknownOption(VendorOutputObject)

const decodeChoiceArray = Schema.decodeUnknownOption(Schema.Array(VendorChoiceItem))

const nonEmptyAssistant = Option.liftPredicate(hasAssistantPayload)

const LenientAssistantObject = Wire.loose({
  tool_calls: soft(Schema.Array(Schema.Union([VendorToolCall, Schema.Json])))
})

const decodeLenientAssistantObject = Schema.decodeUnknownOption(LenientAssistantObject)

const parseAssistantFromObject = (raw: Schema.JsonObject): Option.Option<Message.Assistant> => {
  const decoded = Option.flatMap(decodeVendorChatMessage({ ...raw, role: "assistant" }), toChatCompletionsMessage)

  if (Option.isSome(decoded)) return nonEmptyAssistant(Chat.parseAssistant(decoded.value))

  const normalized = Option.getOrElse(decodeLenientAssistantObject(raw), (): Schema.JsonObject => raw)

  return nonEmptyAssistant(Chat.parseAssistant(normalized))
}

export const parseVendorOutput = (raw: Schema.Json): ParsedVendorOutput => {
  if (raw === null) return emptyVendorOutput

  if (Predicate.isString(raw)) {
    return raw === ""
      ? emptyVendorOutput
      : { reply: Option.some({ role: "assistant", content: raw }), finishReason: Option.none() }
  }

  if (Array.isArray(raw)) {
    const first = raw[0]

    if (first === undefined) return emptyVendorOutput

    if (Wire.isJsonObject(first) && Predicate.isString(first["type"])) {
      const blocks = raw.filter(Wire.isJsonObject)

      return {
        reply: nonEmptyAssistant(Anthropic.assistantOf(blocks)),
        finishReason: Option.none()
      }
    }

    const choices = decodeChoiceArray(raw)

    if (Option.isSome(choices)) {
      const firstChoice = choices.value[0]

      if (firstChoice !== undefined) {
        const finishReason = Option.fromUndefinedOr(firstChoice.finish_reason ?? firstChoice.stop_reason)

        if (firstChoice.message !== undefined) {
          return { reply: parseVendorOutput(firstChoice.message).reply, finishReason }
        }
      }
    }

    if (Wire.isJsonObject(first) && first["role"] === "assistant") {
      return parseVendorOutput(first)
    }

    return emptyVendorOutput
  }

  if (!Wire.isJsonObject(raw)) {
    return { reply: Option.some({ role: "assistant", content: String(raw) }), finishReason: Option.none() }
  }

  const obj = decodeVendorOutputObject(raw)

  if (Option.isNone(obj)) return emptyVendorOutput

  const directReason = Option.fromUndefinedOr(obj.value.finish_reason ?? obj.value.stop_reason)
  const firstChoice = obj.value.choices?.[0]

  if (firstChoice !== undefined) {
    const finishReason = Option.orElse(
      Option.fromUndefinedOr(firstChoice.finish_reason ?? firstChoice.stop_reason),
      () => directReason
    )

    if (firstChoice.message !== undefined) {
      return { reply: parseVendorOutput(firstChoice.message).reply, finishReason }
    }
  }

  if (
    Array.isArray(obj.value.content) &&
    (obj.value.type === "message" || isAnthropicMessageList([raw]))
  ) {
    const blocks = obj.value.content.filter(Wire.isJsonObject)

    return {
      reply: nonEmptyAssistant(Anthropic.assistantOf(blocks)),
      finishReason: directReason
    }
  }

  if (obj.value.role === "assistant" || obj.value.content !== undefined || obj.value.tool_calls !== undefined) {
    return { reply: parseAssistantFromObject(raw), finishReason: directReason }
  }

  return { reply: Option.none(), finishReason: directReason }
}

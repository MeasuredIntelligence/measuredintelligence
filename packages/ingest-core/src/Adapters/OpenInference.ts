import { type Message, Tool, Wire } from "@measuredintelligence/evals-core/schemas"
import { Option, Result, Schema, Struct } from "effect"
import type { DropReason } from "../IngestCall.ts"
import type {
  ExtractedCall,
  SpanAdapter,
  SpanContextContribution,
  TraceContext,
  UnmatchedSpan
} from "../internal/adapter.ts"
import * as Normalize from "../internal/ingestNormalize.ts"
import type * as Otlp from "../Otlp.ts"

const INPUT_MESSAGE_PATTERN = /^llm\.input_messages\.(\d+)\.message\.(.+)$/

const OUTPUT_MESSAGE_PATTERN = /^llm\.output_messages\.(\d+)\.message\.(.+)$/

const CONTENT_PART_PATTERN = /^contents\.(\d+)\.message_content\.(.+)$/

const CONTENT_TOOL_CALL_PATTERN = /^contents\.(\d+)\.tool_call\.(.+)$/

const TOOL_CALL_PATTERN = /^tool_calls\.(\d+)\.tool_call\.(.+)$/

const TOOL_DEF_PATTERN = /^llm\.tools\.(\d+)\.tool\.(.+)$/

const InvocationParams = Normalize.SamplingInput.mapFields(
  Struct.assign({
    model: Normalize.soft(Normalize.TrimmedModelName)
  })
)

const OpenInferenceAttrs = Schema.Struct({
  "openinference.span.kind": Normalize.soft(Normalize.TrimmedNonEmpty),
  "llm.model_name": Normalize.soft(Normalize.TrimmedModelName),
  "llm.response.model_name": Normalize.soft(Normalize.TrimmedModelName),
  "llm.request.model_name": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.response.model": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.request.model": Normalize.soft(Normalize.TrimmedModelName),
  "llm.invocation_parameters": Normalize.soft(Normalize.jsonOrJsonString(InvocationParams)),
  "llm.token_count.prompt": Normalize.soft(Normalize.FiniteCoerced),
  "llm.token_count.completion": Normalize.soft(Normalize.FiniteCoerced),
  "llm.token_count.prompt_details.cache_read": Normalize.soft(Normalize.FiniteCoerced),
  "llm.token_count.completion_details.reasoning": Normalize.soft(Normalize.FiniteCoerced),
  "llm.cost.total": Normalize.soft(Normalize.FiniteCoerced),
  "llm.finish_reason": Normalize.soft(Normalize.TrimmedNonEmpty),
  "gen_ai.response.finish_reasons": Normalize.soft(Normalize.StringArrayCoerced)
})

const OpenInferenceContextAttrs = Schema.Struct({
  "tag.tags": Normalize.soft(Normalize.StringArrayCoerced)
})

const OpenInferenceClassifyAttrs = Schema.Struct({
  "openinference.span.kind": Normalize.soft(Normalize.TrimmedNonEmpty)
})

const ContentPartBucket = Schema.Struct({
  type: Schema.optionalKey(Normalize.TrimmedNonEmpty),
  text: Schema.optionalKey(Schema.String),
  content: Schema.optionalKey(Schema.String),
  "image.image_url.url": Normalize.soft(Schema.String),
  "image.image.url": Normalize.soft(Schema.String),
  "image.url": Normalize.soft(Schema.String),
  "image_url.url": Normalize.soft(Schema.String)
})

const ToolCallBucket = Schema.Struct({
  id: Normalize.soft(Schema.String),
  "function.name": Normalize.soft(Normalize.TrimmedNonEmpty),
  "function.arguments": Schema.optionalKey(Schema.Json)
})

const MessageBucket = Schema.Struct({
  role: Normalize.soft(Schema.String),
  content: Schema.optionalKey(Schema.String),
  reasoning_content: Normalize.soft(Schema.String),
  tool_call_id: Normalize.soft(Schema.String),
  name: Normalize.soft(Normalize.TrimmedNonEmpty)
})

const ToolDefBucket = Schema.Struct({
  json_schema: Normalize.soft(Normalize.jsonOrJsonString(Schema.JsonObject)),
  name: Normalize.soft(Normalize.TrimmedNonEmpty),
  description: Normalize.soft(Schema.String)
})

const decodeOpenInferenceAttrs = Schema.decodeUnknownOption(OpenInferenceAttrs)

const decodeContextAttrs = Schema.decodeUnknownOption(OpenInferenceContextAttrs)

const decodeClassifyAttrs = Schema.decodeUnknownOption(OpenInferenceClassifyAttrs)

const decodeContentPartBucket = Schema.decodeUnknownOption(ContentPartBucket)

const decodeToolCallBucket = Schema.decodeUnknownOption(ToolCallBucket)

const decodeMessageBucket = Schema.decodeUnknownOption(MessageBucket)

const decodeToolDefBucket = Schema.decodeUnknownOption(ToolDefBucket)

interface ParsedContentParts {
  readonly contentParts: ReadonlyArray<Message.ContentPart>
  readonly reasoningParts: ReadonlyArray<string>
  readonly sawToolUse: boolean
}

const parseIndexedContentParts = (
  fields: Schema.JsonObject,
  role: "assistant" | "other"
): Result.Result<ParsedContentParts, DropReason> => {
  const rawParts = Normalize.collectIndexed(fields, CONTENT_PART_PATTERN)
  const contentParts: Array<Message.ContentPart> = []
  const reasoningParts: Array<string> = []
  let sawToolUse = false

  for (const partFields of rawParts) {
    const decoded = decodeContentPartBucket(partFields)

    if (Option.isNone(decoded)) return Result.fail("malformed_messages")

    const part = decoded.value
    const text = part.text ?? part.content

    const imageUrl = part["image.image_url.url"] ??
      part["image.image.url"] ??
      part["image.url"] ??
      part["image_url.url"]

    if (part.type !== undefined) {
      if (part.type === "text") {
        contentParts.push({ type: "text", text: text ?? "" })
        continue
      }

      if (part.type === "image" || part.type === "image_url") {
        if (imageUrl === undefined || imageUrl === "") return Result.fail("malformed_messages")

        contentParts.push({ type: "image_url", image_url: { url: imageUrl } })
        continue
      }

      if (part.type === "tool_use") {
        if (role !== "assistant") return Result.fail("unsupported_content")

        sawToolUse = true
        continue
      }

      if (part.type === "reasoning" || part.type === "thinking") {
        if (role !== "assistant") return Result.fail("unsupported_content")

        if (text !== undefined && text !== "") reasoningParts.push(text)
        continue
      }

      return Result.fail("unsupported_content")
    } else if (imageUrl !== undefined && imageUrl !== "") {
      contentParts.push({ type: "image_url", image_url: { url: imageUrl } })
    } else if (text !== undefined) {
      contentParts.push({ type: "text", text })
    }
  }

  return Result.succeed({ contentParts, reasoningParts, sawToolUse })
}

const parseIndexedToolCalls = (
  fields: Schema.JsonObject,
  pattern: RegExp
): Result.Result<ReadonlyArray<Message.ToolCall>, DropReason> => {
  const rawCalls = Normalize.collectIndexed(fields, pattern)
  const calls: Array<Message.ToolCall> = []

  for (const callFields of rawCalls) {
    const call = Option.getOrElse(decodeToolCallBucket(callFields), (): typeof ToolCallBucket.Type => ({}))
    const fnName = call["function.name"]

    if (fnName === undefined) return Result.fail("malformed_messages")

    const id = call.id ?? ""
    const args = Normalize.normalizeToolArguments(Option.fromUndefinedOr(call["function.arguments"]))

    if (Result.isFailure(args)) return Result.fail("malformed_tool_arguments")

    calls.push(Wire.compact<Message.ToolCall>({
      id,
      type: "function",
      name: Tool.Name.make(fnName),
      arguments: args.success
    }))
  }

  return Result.succeed(calls)
}

const buildAssistantMessage = (
  fields: Schema.JsonObject
): Result.Result<Message.Assistant, DropReason> => {
  const parts = parseIndexedContentParts(fields, "assistant")

  if (Result.isFailure(parts)) return Result.fail(parts.failure)

  if (parts.success.contentParts.some((part) => part.type !== "text")) return Result.fail("unsupported_content")

  const directToolCalls = parseIndexedToolCalls(fields, TOOL_CALL_PATTERN)

  if (Result.isFailure(directToolCalls)) return Result.fail(directToolCalls.failure)

  let toolCalls = directToolCalls.success

  if (parts.success.sawToolUse && toolCalls.length === 0) {
    const contentToolCalls = parseIndexedToolCalls(fields, CONTENT_TOOL_CALL_PATTERN)

    if (Result.isFailure(contentToolCalls)) return Result.fail(contentToolCalls.failure)

    if (contentToolCalls.success.length === 0) return Result.fail("malformed_messages")

    toolCalls = contentToolCalls.success
  }

  const decodedMsg = decodeMessageBucket(fields)

  if (Option.isNone(decodedMsg)) return Result.fail("malformed_messages")

  const msg = decodedMsg.value

  const contentFromParts = parts.success.contentParts
    .flatMap((part) => part.type === "text" ? [part.text] : [])
    .join("")

  const text = contentFromParts !== "" ? contentFromParts : (msg.content ?? "")
  const reasoningFromParts = parts.success.reasoningParts.join("\n")

  const reasoning = msg.reasoning_content !== undefined && msg.reasoning_content !== ""
    ? msg.reasoning_content
    : reasoningFromParts !== ""
    ? reasoningFromParts
    : undefined

  return Result.succeed(Wire.compact<Message.Assistant>({
    role: "assistant",
    content: text === "" ? undefined : text,
    reasoning_content: reasoning,
    tool_calls: toolCalls.length === 0 ? undefined : toolCalls
  }))
}

const parseMessageContent = (
  fields: Schema.JsonObject,
  plainContent: Option.Option<string>
): Result.Result<Message.Content, DropReason> => {
  const parts = parseIndexedContentParts(fields, "other")

  if (Result.isFailure(parts)) return Result.fail(parts.failure)

  if (parts.success.contentParts.length > 0) {
    return Result.succeed(Normalize.collapseContent(parts.success.contentParts))
  }

  return Result.succeed(Option.getOrElse(plainContent, () => ""))
}

const parseInputMessages = (
  buckets: ReadonlyArray<Schema.JsonObject>
): Result.Result<ReadonlyArray<Message.Message>, DropReason> => {
  const out: Array<Message.Message> = []
  const toolNames = new Map<string, Tool.Name>()

  for (const fields of buckets) {
    const decodedMsg = decodeMessageBucket(fields)

    if (Option.isNone(decodedMsg)) return Result.fail("malformed_messages")

    const msg = decodedMsg.value

    if (msg.role === undefined) return Result.fail("malformed_messages")

    const role = msg.role

    if (role === "system" || role === "developer") {
      const content = parseMessageContent(fields, Option.fromUndefinedOr(msg.content))

      if (Result.isFailure(content)) return Result.fail(content.failure)

      out.push({ role: "system", content: content.success })
      continue
    }

    if (role === "user") {
      const content = parseMessageContent(fields, Option.fromUndefinedOr(msg.content))

      if (Result.isFailure(content)) return Result.fail(content.failure)

      out.push({ role: "user", content: content.success })
      continue
    }

    if (role === "assistant") {
      const assistant = buildAssistantMessage(fields)

      if (Result.isFailure(assistant)) return Result.fail(assistant.failure)

      for (const tc of assistant.success.tool_calls ?? []) {
        if (tc.id !== "") toolNames.set(tc.id, tc.name)
      }

      out.push(assistant.success)
      continue
    }

    if (role === "tool") {
      const content = parseMessageContent(fields, Option.fromUndefinedOr(msg.content))

      if (Result.isFailure(content)) return Result.fail(content.failure)

      const toolCallId = msg.tool_call_id ?? ""
      const explicitName = Option.map(Option.fromUndefinedOr(msg.name), Tool.Name.make)

      const name = Option.orElse(
        explicitName,
        () => toolCallId !== "" ? Option.fromUndefinedOr(toolNames.get(toolCallId)) : Option.none()
      )

      out.push(Wire.compact<Message.Tool>({
        role: "tool",
        tool_call_id: toolCallId,
        content: content.success,
        name: Option.getOrUndefined(name)
      }))
      continue
    }

    return Result.fail("malformed_messages")
  }

  return Result.succeed(out)
}

const parseTools = (attrs: Schema.JsonObject): ReadonlyArray<Tool.Tool> => {
  const buckets = Normalize.collectIndexed(attrs, TOOL_DEF_PATTERN)
  const tools: Array<Tool.Tool> = []

  for (const fields of buckets) {
    const bucket = Option.getOrElse(decodeToolDefBucket(fields), (): typeof ToolDefBucket.Type => ({}))
    const base: Schema.JsonObject = bucket.json_schema ?? {}

    const isRawParametersSchema = base["type"] === "object" &&
      base["function"] === undefined &&
      base["parameters"] === undefined &&
      base["inputSchema"] === undefined &&
      base["input_schema"] === undefined

    const merged: Schema.JsonObject = isRawParametersSchema
      ? Wire.compact<Schema.JsonObject>({
        type: "function",
        name: bucket.name,
        description: bucket.description,
        parameters: base
      })
      : Wire.compact<Schema.JsonObject>({
        ...base,
        name: base["name"] ?? bucket.name,
        description: base["description"] ?? bucket.description
      })

    const normalized = Normalize.normalizeTool(merged)

    if (Option.isSome(normalized)) tools.push(normalized.value)
  }

  return tools
}

const extract = (
  span: Otlp.Span,
  attrs: Schema.JsonObject,
  context: TraceContext
): Option.Option<Result.Result<ExtractedCall, DropReason>> => {
  const decoded = Option.getOrElse(decodeOpenInferenceAttrs(attrs), (): typeof OpenInferenceAttrs.Type => ({}))
  const spanKind = decoded["openinference.span.kind"]

  if (spanKind !== undefined && spanKind !== "LLM") return Option.none()

  const inputBuckets = Normalize.collectIndexed(attrs, INPUT_MESSAGE_PATTERN)
  const outputBuckets = Normalize.collectIndexed(attrs, OUTPUT_MESSAGE_PATTERN)

  if (inputBuckets.length === 0 && outputBuckets.length === 0) return Option.none()

  const parsedInput = parseInputMessages(inputBuckets)

  if (Result.isFailure(parsedInput)) return Option.some(Result.fail(parsedInput.failure))

  let reply: Option.Option<Message.Assistant> = Option.none()
  const firstOutputBucket = outputBuckets[0]

  if (firstOutputBucket !== undefined) {
    const firstOutput = buildAssistantMessage(firstOutputBucket)

    if (Result.isFailure(firstOutput)) return Option.some(Result.fail(firstOutput.failure))

    if (Normalize.hasAssistantPayload(firstOutput.success)) reply = Option.some(firstOutput.success)
  }

  if (parsedInput.success.length === 0 && Option.isNone(reply)) {
    return Option.some(Result.fail("missing_content"))
  }

  const tools = parseTools(attrs)
  const toolsCaptured = tools.length > 0
  const invocationParams = decoded["llm.invocation_parameters"]

  const model = Option.fromUndefinedOr(
    decoded["llm.response.model_name"] ??
      decoded["llm.model_name"] ??
      decoded["gen_ai.response.model"] ??
      decoded["llm.request.model_name"] ??
      invocationParams?.model ??
      decoded["gen_ai.request.model"]
  )

  const sampling = Option.flatMap(
    Option.fromUndefinedOr(invocationParams),
    Normalize.samplingFromInput
  )

  const usage = Normalize.buildUsage({
    promptTokens: Option.fromUndefinedOr(decoded["llm.token_count.prompt"]),
    completionTokens: Option.fromUndefinedOr(decoded["llm.token_count.completion"]),
    cachedInputTokens: Option.fromUndefinedOr(decoded["llm.token_count.prompt_details.cache_read"]),
    reasoningTokens: Option.fromUndefinedOr(decoded["llm.token_count.completion_details.reasoning"]),
    cost: Option.fromUndefinedOr(decoded["llm.cost.total"]),
    inputIncludesCacheRead: true,
    outputExcludesReasoning: false
  })

  const error = Normalize.spanError(span, attrs)

  const rawFinishReason = Option.orElse(
    Option.fromUndefinedOr(decoded["llm.finish_reason"]),
    () => Normalize.firstNonEmptyString(Option.fromUndefinedOr(decoded["gen_ai.response.finish_reasons"]))
  )

  const finishReason = Normalize.normalizeFinishReason(rawFinishReason, reply, Option.isSome(error))

  const time = Normalize.timeSpanFromNanos(
    Option.fromUndefinedOr(span.startTimeUnixNano),
    Option.fromUndefinedOr(span.endTimeUnixNano)
  )

  return Option.some(Result.succeed(Normalize.buildExtractedCall({
    externalSpanId: Normalize.externalSpanIdOf(span),
    traceKey: context.traceKey,
    messages: parsedInput.success,
    reply,
    tools,
    toolsCaptured,
    model,
    sampling,
    finishReason,
    usage,
    time,
    error,
    firstTokenMs: Option.none(),
    at: Normalize.spanAt(span),
    session: context.session,
    endUser: context.endUser,
    labels: context.labels
  })))
}

const classifyUnmatched = (attrs: Schema.JsonObject): Option.Option<UnmatchedSpan> =>
  Option.flatMap(decodeClassifyAttrs(attrs), (decoded) => {
    const spanKind = decoded["openinference.span.kind"]

    if (spanKind === undefined) return Option.none()

    return Option.some(spanKind === "LLM" ? "missing_content" : "not_llm_span")
  })

const extractContext = (attrs: Schema.JsonObject): SpanContextContribution => {
  const decoded = Option.getOrElse(decodeContextAttrs(attrs), (): typeof OpenInferenceContextAttrs.Type => ({}))

  return {
    session: Option.none(),
    endUser: Option.none(),
    labels: decoded["tag.tags"] !== undefined ? Normalize.tagEntries(decoded["tag.tags"]) : []
  }
}

export const adapter: SpanAdapter = { extract, classifyUnmatched, extractContext }

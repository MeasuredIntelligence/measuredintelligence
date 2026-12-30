import { type Message, Time, Tool, Wire } from "@measuredintelligence/evals-core/schemas"
import { Option, Predicate, Result, Schema } from "effect"
import type { DropReason, Session } from "../IngestCall.ts"
import type {
  ExtractedCall,
  SpanAdapter,
  SpanContextContribution,
  TraceContext,
  UnmatchedSpan
} from "../internal/adapter.ts"
import * as Normalize from "../internal/ingestNormalize.ts"
import type * as Otlp from "../Otlp.ts"

const VERCEL_LLM_OPS: ReadonlySet<string> = new Set([
  "ai.generateText.doGenerate",
  "ai.streamText.doStream",
  "ai.generateObject.doGenerate",
  "ai.streamObject.doStream"
])

const CONTEXT_PREFIXES = ["ai.settings.context.", "ai.telemetry.metadata."] as const

const VercelContextAttrs = Schema.Struct({
  "ai.telemetry.metadata.sessionId": Normalize.soft(Normalize.TrimmedSessionId),
  "ai.telemetry.metadata.session_id": Normalize.soft(Normalize.TrimmedSessionId),
  "ai.settings.context.sessionId": Normalize.soft(Normalize.TrimmedSessionId),
  "ai.settings.context.session_id": Normalize.soft(Normalize.TrimmedSessionId),
  "ai.telemetry.metadata.userId": Normalize.soft(Normalize.TrimmedEndUserId),
  "ai.telemetry.metadata.user_id": Normalize.soft(Normalize.TrimmedEndUserId),
  "ai.settings.context.userId": Normalize.soft(Normalize.TrimmedEndUserId),
  "ai.settings.context.user_id": Normalize.soft(Normalize.TrimmedEndUserId)
})

const RESERVED_CONTEXT_KEYS: ReadonlySet<string> = new Set(Object.keys(VercelContextAttrs.fields))

const VercelAiAttrs = Schema.Struct({
  "ai.operationId": Normalize.soft(Normalize.TrimmedNonEmpty),
  "ai.prompt.messages": Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json))),
  "ai.prompt.tools": Normalize.soft(
    Normalize.jsonOrJsonString(
      Schema.Array(Schema.Union([Schema.fromJsonString(Schema.JsonObject), Schema.Json]))
    )
  ),
  "ai.response.text": Normalize.soft(Schema.String),
  "ai.response.object": Schema.optionalKey(Schema.Json),
  "ai.response.reasoning": Normalize.soft(Schema.String),
  "ai.response.toolCalls": Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json))),
  "ai.response.model": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.response.model": Normalize.soft(Normalize.TrimmedModelName),
  "ai.model.id": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.request.model": Normalize.soft(Normalize.TrimmedModelName),
  "ai.settings.temperature": Normalize.soft(Normalize.FiniteCoerced),
  "ai.settings.topP": Normalize.soft(Normalize.FiniteCoerced),
  "ai.settings.topK": Normalize.soft(Normalize.IntCoerced),
  "ai.settings.maxOutputTokens": Normalize.soft(Normalize.IntCoerced),
  "ai.settings.maxTokens": Normalize.soft(Normalize.IntCoerced),
  "ai.settings.stopSequences": Normalize.soft(Normalize.StringArrayCoerced),
  "ai.settings.seed": Normalize.soft(Normalize.IntCoerced),
  "ai.usage.inputTokens": Normalize.soft(Normalize.FiniteCoerced),
  "ai.usage.promptTokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.input_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "ai.usage.outputTokens": Normalize.soft(Normalize.FiniteCoerced),
  "ai.usage.completionTokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.output_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "ai.usage.cachedInputTokens": Normalize.soft(Normalize.FiniteCoerced),
  "ai.usage.inputTokenDetails.cacheReadTokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.cache_read.input_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "ai.usage.reasoningTokens": Normalize.soft(Normalize.FiniteCoerced),
  "ai.usage.outputTokenDetails.reasoningTokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.reasoning.output_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "ai.response.finishReason": Normalize.soft(Normalize.TrimmedNonEmpty),
  "gen_ai.response.finish_reasons": Normalize.soft(Normalize.StringArrayCoerced),
  "ai.response.msToFirstChunk": Normalize.soft(Normalize.FiniteCoerced.pipe(Schema.decodeTo(Time.Millis)))
})

const VercelClassifyAttrs = Schema.Struct({
  "ai.operationId": Normalize.soft(Normalize.TrimmedNonEmpty)
})

const decodeVercelAiAttrs = Schema.decodeUnknownOption(VercelAiAttrs)

const decodeContextAttrs = Schema.decodeUnknownOption(VercelContextAttrs)

const decodeClassifyAttrs = Schema.decodeUnknownOption(VercelClassifyAttrs)

const resolveImageUrl = (rawImage: string, mimeType: Option.Option<string>): string => {
  if (rawImage.startsWith("http://") || rawImage.startsWith("https://") || rawImage.startsWith("data:")) {
    return rawImage
  }

  const mime = Option.getOrElse(Option.filter(mimeType, (m) => m !== ""), () => "image/png")

  return `data:${mime};base64,${rawImage}`
}

const formatToolResultValue = (raw: Option.Option<Schema.Json>): string => {
  if (Option.isNone(raw) || raw.value === null) return ""

  const value = raw.value

  if (Predicate.isString(value)) return value

  if (Wire.isJsonObject(value)) {
    const type = value["type"]
    const inner = value["value"]

    if ((type === "text" || type === "error-text") && Predicate.isString(inner)) return inner

    if ((type === "json" || type === "error-json") && inner !== undefined) {
      return Predicate.isString(inner) ? inner : JSON.stringify(inner)
    }
  }

  return JSON.stringify(value)
}

const parseToolCallEntry = (
  entry: Schema.Json
): Result.Result<Message.ToolCall, DropReason> => {
  if (!Wire.isJsonObject(entry)) return Result.fail("malformed_messages")

  const nameRaw = entry["toolName"]
  const trimmedName = Predicate.isString(nameRaw) ? nameRaw.trim() : ""

  if (trimmedName === "") return Result.fail("malformed_messages")

  const id = Predicate.isString(entry["toolCallId"]) ? entry["toolCallId"] : ""
  const rawArgs = entry["args"] !== undefined ? entry["args"] : entry["input"]
  const args = Normalize.normalizeToolArguments(Option.fromUndefinedOr(rawArgs))

  if (Result.isFailure(args)) return Result.fail("malformed_tool_arguments")

  return Result.succeed(Wire.compact<Message.ToolCall>({
    id,
    type: "function",
    name: Tool.Name.make(trimmedName),
    arguments: args.success
  }))
}

const parseContentArray = (
  items: ReadonlyArray<Schema.Json>
): Result.Result<ReadonlyArray<Message.ContentPart>, DropReason> => {
  const parts: Array<Message.ContentPart> = []

  for (const item of items) {
    if (!Wire.isJsonObject(item)) return Result.fail("malformed_messages")

    const type = item["type"]

    if (!Predicate.isString(type)) return Result.fail("malformed_messages")

    if (type === "text") {
      const text = item["text"]

      if (Predicate.isString(text)) parts.push({ type: "text", text })
      continue
    }

    if (type === "image") {
      const image = item["image"]

      if (!Predicate.isString(image) || image === "") return Result.fail("unsupported_content")

      const mimeRaw = item["mimeType"] ?? item["mediaType"]
      const mimeType = Predicate.isString(mimeRaw) ? Option.some(mimeRaw) : Option.none()

      parts.push({ type: "image_url", image_url: { url: resolveImageUrl(image, mimeType) } })
      continue
    }

    if (type === "file") {
      const mimeRaw = item["mediaType"] ?? item["mimeType"]
      const data = item["data"]

      if (Predicate.isString(mimeRaw) && mimeRaw.startsWith("image/") && Predicate.isString(data) && data !== "") {
        parts.push({ type: "image_url", image_url: { url: resolveImageUrl(data, Option.some(mimeRaw)) } })
        continue
      }

      return Result.fail("unsupported_content")
    }

    if (type === "audio" || type === "video") return Result.fail("unsupported_content")
  }

  return Result.succeed(parts)
}

const parseAssistantContent = (
  content: Schema.Json
): Result.Result<Message.Assistant, DropReason> => {
  if (Predicate.isString(content)) {
    return Result.succeed(Wire.compact<Message.Assistant>({
      role: "assistant",
      content: content === "" ? undefined : content
    }))
  }

  if (!Array.isArray(content)) return Result.fail("malformed_messages")

  const texts: Array<string> = []
  const reasonings: Array<string> = []
  const toolCalls: Array<Message.ToolCall> = []

  for (const part of content) {
    if (!Wire.isJsonObject(part)) return Result.fail("malformed_messages")

    const type = part["type"]

    if (!Predicate.isString(type)) return Result.fail("malformed_messages")

    if (type === "text") {
      const text = part["text"]

      if (Predicate.isString(text)) texts.push(text)
      continue
    }

    if (type === "reasoning") {
      const text = Predicate.isString(part["text"])
        ? part["text"]
        : Predicate.isString(part["reasoning"])
        ? part["reasoning"]
        : ""

      if (text !== "") reasonings.push(text)
      continue
    }

    if (type === "tool-call") {
      const parsed = parseToolCallEntry(part)

      if (Result.isFailure(parsed)) return Result.fail(parsed.failure)

      toolCalls.push(parsed.success)
      continue
    }

    if (type === "image" || type === "audio" || type === "video" || type === "file") {
      return Result.fail("unsupported_content")
    }
  }

  const text = texts.join("")
  const reasoning = reasonings.join("\n")

  return Result.succeed(Wire.compact<Message.Assistant>({
    role: "assistant",
    content: text === "" ? undefined : text,
    reasoning_content: reasoning === "" ? undefined : reasoning,
    tool_calls: toolCalls.length === 0 ? undefined : toolCalls
  }))
}

const parsePromptMessages = (
  items: ReadonlyArray<Schema.Json>
): Result.Result<ReadonlyArray<Message.Message>, DropReason> => {
  const out: Array<Message.Message> = []
  const toolNames = new Map<string, Tool.Name>()

  for (const item of items) {
    if (!Wire.isJsonObject(item)) return Result.fail("malformed_messages")

    const roleRaw = item["role"]
    const content = item["content"]

    if (!Predicate.isString(roleRaw) || content === undefined) return Result.fail("malformed_messages")

    if (roleRaw === "system" || roleRaw === "developer") {
      if (Predicate.isString(content)) {
        out.push({ role: "system", content })
      } else if (Array.isArray(content)) {
        const parts = parseContentArray(content)

        if (Result.isFailure(parts)) return Result.fail(parts.failure)

        out.push({ role: "system", content: Normalize.collapseContent(parts.success) })
      } else {
        return Result.fail("malformed_messages")
      }

      continue
    }

    if (roleRaw === "user") {
      if (Predicate.isString(content)) {
        out.push({ role: "user", content })
      } else if (Array.isArray(content)) {
        const parts = parseContentArray(content)

        if (Result.isFailure(parts)) return Result.fail(parts.failure)

        out.push({ role: "user", content: Normalize.collapseContent(parts.success) })
      } else {
        return Result.fail("malformed_messages")
      }

      continue
    }

    if (roleRaw === "assistant") {
      const assistant = parseAssistantContent(content)

      if (Result.isFailure(assistant)) return Result.fail(assistant.failure)

      for (const tc of assistant.success.tool_calls ?? []) {
        if (tc.id !== "") toolNames.set(tc.id, tc.name)
      }

      out.push(assistant.success)
      continue
    }

    if (roleRaw === "tool") {
      if (Predicate.isString(content)) {
        out.push({ role: "tool", tool_call_id: "", content })
        continue
      }

      if (!Array.isArray(content)) return Result.fail("malformed_messages")

      const toolResults: Array<Message.Tool> = []
      const remaining: Array<Schema.Json> = []

      for (const part of content) {
        if (!Wire.isJsonObject(part)) return Result.fail("malformed_messages")

        if (part["type"] === "tool-result") {
          const id = Predicate.isString(part["toolCallId"]) ? part["toolCallId"] : ""
          const nameRaw = part["toolName"]
          const trimmedName = Predicate.isString(nameRaw) ? nameRaw.trim() : ""

          const explicitName = trimmedName !== ""
            ? Option.some(Tool.Name.make(trimmedName))
            : Option.none()

          const name = Option.orElse(
            explicitName,
            () => id !== "" ? Option.fromUndefinedOr(toolNames.get(id)) : Option.none()
          )

          const rawResult = part["result"] !== undefined ? part["result"] : part["output"]

          toolResults.push(Wire.compact<Message.Tool>({
            role: "tool",
            tool_call_id: id,
            content: formatToolResultValue(Option.fromUndefinedOr(rawResult)),
            name: Option.getOrUndefined(name)
          }))
        } else {
          remaining.push(part)
        }
      }

      const parsedRemaining = remaining.length > 0
        ? parseContentArray(remaining)
        : Result.succeed<ReadonlyArray<Message.ContentPart>>([])

      if (Result.isFailure(parsedRemaining)) return Result.fail(parsedRemaining.failure)

      if (toolResults.length > 0) {
        for (const tr of toolResults) out.push(tr)
      } else {
        out.push({ role: "tool", tool_call_id: "", content: Normalize.collapseContent(parsedRemaining.success) })
      }

      continue
    }

    return Result.fail("malformed_messages")
  }

  return Result.succeed(out)
}

const parseResponseReply = (
  decoded: typeof VercelAiAttrs.Type,
  hasToolCalls: boolean
): Result.Result<Option.Option<Message.Assistant>, DropReason> => {
  const rawObject = decoded["ai.response.object"]

  const responseObject = rawObject === undefined || rawObject === null
    ? Option.none()
    : Option.some(Predicate.isString(rawObject) ? rawObject : JSON.stringify(rawObject))

  const contentOpt = Option.orElse(
    Option.filter(Option.fromUndefinedOr(decoded["ai.response.text"]), (s) => s !== ""),
    () => Option.filter(responseObject, (s) => s !== "")
  )

  const reasoningOpt = Option.filter(Option.fromUndefinedOr(decoded["ai.response.reasoning"]), (s) => s !== "")
  const toolCalls: Array<Message.ToolCall> = []

  if (hasToolCalls) {
    const rawToolCalls = decoded["ai.response.toolCalls"]

    if (rawToolCalls === undefined) return Result.fail("malformed_messages")

    for (const entry of rawToolCalls) {
      const parsed = parseToolCallEntry(entry)

      if (Result.isFailure(parsed)) return Result.fail(parsed.failure)

      toolCalls.push(parsed.success)
    }
  }

  if (Option.isNone(contentOpt) && Option.isNone(reasoningOpt) && toolCalls.length === 0) {
    return Result.succeed(Option.none())
  }

  return Result.succeed(Option.some(Wire.compact<Message.Assistant>({
    role: "assistant",
    content: Option.getOrUndefined(contentOpt),
    reasoning_content: Option.getOrUndefined(reasoningOpt),
    tool_calls: toolCalls.length === 0 ? undefined : toolCalls
  })))
}

const extractContextLabels = (
  attrs: Schema.JsonObject
): ReadonlyArray<readonly [string, string]> => {
  const entries: Array<readonly [string, string]> = []

  for (const prefix of CONTEXT_PREFIXES) {
    for (const [key, value] of Object.entries(attrs)) {
      if (RESERVED_CONTEXT_KEYS.has(key) || !key.startsWith(prefix)) continue

      const labelKey = key.slice(prefix.length)

      if (Predicate.isString(value)) entries.push([labelKey, value])
      else if (Predicate.isNumber(value) || Predicate.isBoolean(value)) entries.push([labelKey, String(value)])
    }
  }

  return entries
}

const extractContext = (attrs: Schema.JsonObject): SpanContextContribution => {
  const decoded = Option.getOrElse(decodeContextAttrs(attrs), (): typeof VercelContextAttrs.Type => ({}))

  const sessionId = decoded["ai.telemetry.metadata.sessionId"] ??
    decoded["ai.telemetry.metadata.session_id"] ??
    decoded["ai.settings.context.sessionId"] ??
    decoded["ai.settings.context.session_id"]

  const endUserId = decoded["ai.telemetry.metadata.userId"] ??
    decoded["ai.telemetry.metadata.user_id"] ??
    decoded["ai.settings.context.userId"] ??
    decoded["ai.settings.context.user_id"]

  return {
    session: Option.map(
      Option.fromUndefinedOr(sessionId),
      (id): Session => ({ id, via: "session_id" })
    ),
    endUser: Option.fromUndefinedOr(endUserId),
    labels: extractContextLabels(attrs)
  }
}

const extract = (
  span: Otlp.Span,
  attrs: Schema.JsonObject,
  context: TraceContext
): Option.Option<Result.Result<ExtractedCall, DropReason>> => {
  const decoded = Option.getOrElse(decodeVercelAiAttrs(attrs), (): typeof VercelAiAttrs.Type => ({}))
  const opId = decoded["ai.operationId"]

  if (opId !== undefined && !VERCEL_LLM_OPS.has(opId)) return Option.none()

  const hasPromptMessages = Object.hasOwn(attrs, "ai.prompt.messages")
  const hasResponseToolCalls = Object.hasOwn(attrs, "ai.response.toolCalls")

  const hasContent = hasPromptMessages ||
    Object.hasOwn(attrs, "ai.response.text") ||
    Object.hasOwn(attrs, "ai.response.object") ||
    hasResponseToolCalls

  if (!hasContent) return Option.none()

  let messages: ReadonlyArray<Message.Message> = []

  if (hasPromptMessages) {
    const rawPrompt = decoded["ai.prompt.messages"]

    if (rawPrompt === undefined) return Option.some(Result.fail("malformed_messages"))

    const parsedPrompt = parsePromptMessages(rawPrompt)

    if (Result.isFailure(parsedPrompt)) return Option.some(Result.fail(parsedPrompt.failure))

    messages = parsedPrompt.success
  }

  const parsedReply = parseResponseReply(decoded, hasResponseToolCalls)

  if (Result.isFailure(parsedReply)) return Option.some(Result.fail(parsedReply.failure))

  const reply = parsedReply.success

  if (messages.length === 0 && Option.isNone(reply)) {
    return Option.some(Result.fail("missing_content"))
  }

  const toolsCaptured = decoded["ai.prompt.tools"] !== undefined
  const tools = decoded["ai.prompt.tools"] !== undefined ? Normalize.normalizeTools(decoded["ai.prompt.tools"]) : []

  const model = Option.fromUndefinedOr(
    decoded["ai.response.model"] ??
      decoded["gen_ai.response.model"] ??
      decoded["ai.model.id"] ??
      decoded["gen_ai.request.model"]
  )

  const sampling = Normalize.samplingFromInput(Wire.compact<Normalize.SamplingInput>({
    temperature: decoded["ai.settings.temperature"],
    topP: decoded["ai.settings.topP"],
    topK: decoded["ai.settings.topK"],
    max_tokens: decoded["ai.settings.maxOutputTokens"] ?? decoded["ai.settings.maxTokens"],
    stopSequences: decoded["ai.settings.stopSequences"],
    seed: decoded["ai.settings.seed"]
  }))

  const promptTokens = Option.fromUndefinedOr(
    decoded["ai.usage.inputTokens"] ?? decoded["ai.usage.promptTokens"] ?? decoded["gen_ai.usage.input_tokens"]
  )

  const completionTokens = Option.fromUndefinedOr(
    decoded["ai.usage.outputTokens"] ?? decoded["ai.usage.completionTokens"] ?? decoded["gen_ai.usage.output_tokens"]
  )

  const cachedInputTokens = Option.fromUndefinedOr(
    decoded["ai.usage.inputTokenDetails.cacheReadTokens"] ??
      decoded["ai.usage.cachedInputTokens"] ??
      decoded["gen_ai.usage.cache_read.input_tokens"]
  )

  const reasoningTokens = Option.fromUndefinedOr(
    decoded["ai.usage.outputTokenDetails.reasoningTokens"] ??
      decoded["ai.usage.reasoningTokens"] ??
      decoded["gen_ai.usage.reasoning.output_tokens"]
  )

  const usage = Normalize.buildUsage({
    promptTokens,
    completionTokens,
    cachedInputTokens,
    reasoningTokens,
    cost: Option.none(),
    inputIncludesCacheRead: true,
    outputExcludesReasoning: false
  })

  const error = Normalize.spanError(span, attrs)

  const rawFinishReason = Option.orElse(
    Option.fromUndefinedOr(decoded["ai.response.finishReason"]),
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
    firstTokenMs: Option.fromUndefinedOr(decoded["ai.response.msToFirstChunk"]),
    at: Normalize.spanAt(span),
    session: context.session,
    endUser: context.endUser,
    labels: context.labels
  })))
}

const classifyUnmatched = (attrs: Schema.JsonObject): Option.Option<UnmatchedSpan> =>
  Option.flatMap(decodeClassifyAttrs(attrs), (decoded) => {
    const opId = decoded["ai.operationId"]

    if (opId === undefined) return Option.none()

    return Option.some(VERCEL_LLM_OPS.has(opId) ? "missing_content" : "not_llm_span")
  })

export const adapter: SpanAdapter = { extract, classifyUnmatched, extractContext }

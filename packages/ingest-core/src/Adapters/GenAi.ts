import { type Message, Tool, Wire } from "@measuredintelligence/evals-core/schemas"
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

const LLM_GEN_AI_OPERATIONS: ReadonlySet<string> = new Set([
  "chat",
  "text_completion",
  "generate_content"
])

const SystemInstructionsAttr = Schema.Union([
  Normalize.jsonOrJsonString(Schema.Union([Schema.Array(Schema.Json), Schema.JsonObject])),
  Schema.fromJsonString(Schema.String),
  Schema.String
])

const GenAiAttrs = Schema.Struct({
  "gen_ai.operation.name": Normalize.soft(Normalize.TrimmedNonEmpty),
  "gen_ai.system_instructions": Normalize.soft(SystemInstructionsAttr),
  "gen_ai.input.messages": Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json))),
  "gen_ai.output.messages": Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json))),
  "gen_ai.tool.definitions": Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json))),
  "gen_ai.response.model": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.request.model": Normalize.soft(Normalize.TrimmedModelName),
  "gen_ai.request.temperature": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.request.top_p": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.request.top_k": Normalize.soft(Normalize.IntCoerced),
  "gen_ai.request.max_tokens": Normalize.soft(Normalize.IntCoerced),
  "gen_ai.request.stop_sequences": Normalize.soft(Normalize.StringArrayCoerced),
  "gen_ai.request.seed": Normalize.soft(Normalize.IntCoerced),
  "gen_ai.usage.input_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.output_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.cache_read.input_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.details.cache_read_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.reasoning.output_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.reasoning_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.details.reasoning_tokens": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.usage.cost_usd": Normalize.soft(Normalize.FiniteCoerced),
  "operation.cost": Normalize.soft(Normalize.FiniteCoerced),
  "gen_ai.client.operation.time_to_first_chunk": Normalize.soft(Normalize.MillisFromSecondsCoerced),
  "gen_ai.response.finish_reasons": Normalize.soft(Normalize.StringArrayCoerced)
})

const GenAiContextAttrs = Schema.Struct({
  "gen_ai.conversation.id": Normalize.soft(Normalize.TrimmedSessionId)
})

const GenAiClassifyAttrs = Schema.Struct({
  "gen_ai.operation.name": Normalize.soft(Normalize.TrimmedNonEmpty),
  "gen_ai.request.model": Normalize.soft(Normalize.TrimmedNonEmpty),
  "gen_ai.response.model": Normalize.soft(Normalize.TrimmedNonEmpty)
})

const decodeGenAiAttrs = Schema.decodeUnknownOption(GenAiAttrs)

const decodeContextAttrs = Schema.decodeUnknownOption(GenAiContextAttrs)

const decodeClassifyAttrs = Schema.decodeUnknownOption(GenAiClassifyAttrs)

const formatToolResult = (raw: Option.Option<Schema.Json>): string => {
  if (Option.isNone(raw) || raw.value === null) return ""

  if (Predicate.isString(raw.value)) return raw.value

  return JSON.stringify(raw.value)
}

const isImageMedia = (modality: Option.Option<string>, mimeType: Option.Option<string>): boolean => {
  if (Option.isSome(modality)) return modality.value === "image"

  return Option.isSome(mimeType) && mimeType.value.startsWith("image/")
}

const parseMediaPart = (
  part: Schema.JsonObject,
  kind: "uri" | "blob"
): Result.Result<Message.ContentPart, DropReason> => {
  const modality = Predicate.isString(part["modality"]) ? Option.some(part["modality"]) : Option.none()
  const mimeType = Predicate.isString(part["mime_type"]) ? Option.some(part["mime_type"]) : Option.none()

  if (!isImageMedia(modality, mimeType)) return Result.fail("unsupported_content")

  if (kind === "uri") {
    const uri = part["uri"]

    if (!Predicate.isString(uri) || uri === "") return Result.fail("malformed_messages")

    return Result.succeed({ type: "image_url", image_url: { url: uri } })
  }

  const content = part["content"]

  if (!Predicate.isString(content)) return Result.fail("malformed_messages")

  const trimmed = content.trim()

  if (trimmed === "") return Result.fail("malformed_messages")

  if (/^data:/i.test(trimmed)) {
    const normalized = Normalize.normalizeDataUri(trimmed)

    if (Option.isNone(normalized)) return Result.fail("malformed_messages")

    return Result.succeed({ type: "image_url", image_url: { url: normalized.value } })
  }

  const mime = Option.getOrElse(Option.filter(mimeType, (m) => m !== ""), () => "image/png")

  return Result.succeed({ type: "image_url", image_url: { url: `data:${mime};base64,${trimmed}` } })
}

const parseContentParts = (
  rawParts: ReadonlyArray<Schema.Json>
): Result.Result<ReadonlyArray<Message.ContentPart>, DropReason> => {
  const parts: Array<Message.ContentPart> = []

  for (const rawPart of rawParts) {
    if (!Wire.isJsonObject(rawPart)) return Result.fail("malformed_messages")

    const type = rawPart["type"]

    if (!Predicate.isString(type)) return Result.fail("malformed_messages")

    if (type === "text") {
      const text = rawPart["content"]

      if (Predicate.isString(text)) parts.push({ type: "text", text })
      continue
    }

    if (type === "uri" || type === "blob") {
      const media = parseMediaPart(rawPart, type)

      if (Result.isFailure(media)) return Result.fail(media.failure)

      parts.push(media.success)
      continue
    }

    if (type === "audio" || type === "video" || type === "file") {
      return Result.fail("unsupported_content")
    }
  }

  return Result.succeed(parts)
}

const parseAssistantParts = (
  rawParts: ReadonlyArray<Schema.Json>
): Result.Result<Message.Assistant, DropReason> => {
  const texts: Array<string> = []
  const reasonings: Array<string> = []
  const toolCalls: Array<Message.ToolCall> = []

  for (const rawPart of rawParts) {
    if (!Wire.isJsonObject(rawPart)) return Result.fail("malformed_messages")

    const type = rawPart["type"]

    if (!Predicate.isString(type)) return Result.fail("malformed_messages")

    if (type === "text") {
      const text = rawPart["content"]

      if (Predicate.isString(text)) texts.push(text)
      continue
    }

    if (type === "reasoning") {
      const text = rawPart["content"]

      if (Predicate.isString(text) && text !== "") reasonings.push(text)
      continue
    }

    if (type === "tool_call") {
      const nameRaw = rawPart["name"]
      const trimmedName = Predicate.isString(nameRaw) ? nameRaw.trim() : ""

      if (trimmedName === "") return Result.fail("malformed_messages")

      const id = Predicate.isString(rawPart["id"]) ? rawPart["id"] : ""
      const args = Normalize.normalizeToolArguments(Option.fromUndefinedOr(rawPart["arguments"]))

      if (Result.isFailure(args)) return Result.fail("malformed_tool_arguments")

      toolCalls.push(Wire.compact<Message.ToolCall>({
        id,
        type: "function",
        name: Tool.Name.make(trimmedName),
        arguments: args.success
      }))
      continue
    }

    if (type === "uri" || type === "blob" || type === "audio" || type === "video" || type === "file") {
      return Result.fail("unsupported_content")
    }
  }

  const content = texts.join("")
  const reasoning = reasonings.join("\n")

  return Result.succeed(Wire.compact<Message.Assistant>({
    role: "assistant",
    content: content === "" ? undefined : content,
    reasoning_content: reasoning === "" ? undefined : reasoning,
    tool_calls: toolCalls.length === 0 ? undefined : toolCalls
  }))
}

const parseToolResponsePart = (
  part: Schema.JsonObject,
  toolNames: ReadonlyMap<string, Tool.Name>
): Message.Tool => {
  const id = Predicate.isString(part["id"]) ? part["id"] : ""
  const rawResult = part["result"] !== undefined ? part["result"] : part["response"]
  const nameRaw = part["name"]
  const trimmedName = Predicate.isString(nameRaw) ? nameRaw.trim() : ""

  const explicitName = trimmedName !== ""
    ? Option.some(Tool.Name.make(trimmedName))
    : Option.none()

  const inferredName = Option.orElse(
    explicitName,
    () => id !== "" ? Option.fromUndefinedOr(toolNames.get(id)) : Option.none()
  )

  return Wire.compact<Message.Tool>({
    role: "tool",
    tool_call_id: id,
    content: formatToolResult(Option.fromUndefinedOr(rawResult)),
    name: Option.getOrUndefined(inferredName)
  })
}

const parseSystemInstructions = (
  hasKey: boolean,
  decoded: Option.Option<typeof SystemInstructionsAttr.Type>
): Result.Result<Option.Option<Message.Message>, DropReason> => {
  if (!hasKey) return Result.succeed(Option.none())

  if (Option.isNone(decoded)) return Result.fail("malformed_messages")

  const raw = decoded.value

  if (Array.isArray(raw)) {
    const parts = parseContentParts(raw)

    if (Result.isFailure(parts)) return Result.fail(parts.failure)

    if (parts.success.length === 0) return Result.succeed(Option.none())

    return Result.succeed(Option.some({ role: "system", content: Normalize.collapseContent(parts.success) }))
  }

  if (Predicate.isString(raw)) {
    return Result.succeed(raw.trim() === "" ? Option.none() : Option.some({ role: "system", content: raw }))
  }

  return Result.fail("malformed_messages")
}

const parseInputMessages = (
  items: ReadonlyArray<Schema.Json>
): Result.Result<ReadonlyArray<Message.Message>, DropReason> => {
  const out: Array<Message.Message> = []
  const toolNames = new Map<string, Tool.Name>()

  for (const item of items) {
    if (!Wire.isJsonObject(item)) return Result.fail("malformed_messages")

    const roleRaw = item["role"]
    const partsRaw = item["parts"]

    if (!Predicate.isString(roleRaw) || !Array.isArray(partsRaw)) return Result.fail("malformed_messages")

    if (roleRaw === "system" || roleRaw === "developer") {
      const parts = parseContentParts(partsRaw)

      if (Result.isFailure(parts)) return Result.fail(parts.failure)

      out.push({ role: "system", content: Normalize.collapseContent(parts.success) })
      continue
    }

    if (roleRaw === "assistant") {
      const assistant = parseAssistantParts(partsRaw)

      if (Result.isFailure(assistant)) return Result.fail(assistant.failure)

      for (const tc of assistant.success.tool_calls ?? []) {
        if (tc.id !== "") toolNames.set(tc.id, tc.name)
      }

      out.push(assistant.success)
      continue
    }

    if (roleRaw === "user") {
      const toolResults: Array<Message.Tool> = []
      const remaining: Array<Schema.Json> = []

      for (const rawPart of partsRaw) {
        if (!Wire.isJsonObject(rawPart)) return Result.fail("malformed_messages")

        if (rawPart["type"] === "tool_call_response") {
          toolResults.push(parseToolResponsePart(rawPart, toolNames))
        } else {
          remaining.push(rawPart)
        }
      }

      for (const tr of toolResults) out.push(tr)

      if (remaining.length > 0 || toolResults.length === 0) {
        const parts = parseContentParts(remaining)

        if (Result.isFailure(parts)) return Result.fail(parts.failure)

        out.push({ role: "user", content: Normalize.collapseContent(parts.success) })
      }

      continue
    }

    if (roleRaw === "tool") {
      const toolResults: Array<Message.Tool> = []
      const remaining: Array<Schema.Json> = []

      for (const rawPart of partsRaw) {
        if (!Wire.isJsonObject(rawPart)) return Result.fail("malformed_messages")

        if (rawPart["type"] === "tool_call_response") {
          toolResults.push(parseToolResponsePart(rawPart, toolNames))
        } else {
          remaining.push(rawPart)
        }
      }

      const parsedRemaining = remaining.length > 0
        ? parseContentParts(remaining)
        : Result.succeed<ReadonlyArray<Message.ContentPart>>([])

      if (Result.isFailure(parsedRemaining)) return Result.fail(parsedRemaining.failure)

      if (toolResults.length > 0) {
        for (const tr of toolResults) out.push(tr)
      } else {
        const nameRaw = item["name"]
        const trimmedName = Predicate.isString(nameRaw) ? nameRaw.trim() : ""
        const name = trimmedName !== "" ? Tool.Name.make(trimmedName) : undefined

        out.push(Wire.compact<Message.Tool>({
          role: "tool",
          tool_call_id: "",
          content: Normalize.collapseContent(parsedRemaining.success),
          name
        }))
      }

      continue
    }

    return Result.fail("malformed_messages")
  }

  return Result.succeed(out)
}

interface ParsedOutput {
  readonly reply: Option.Option<Message.Assistant>
  readonly finishReason: Option.Option<string>
}

const parseOutputMessages = (
  items: ReadonlyArray<Schema.Json>
): Result.Result<ParsedOutput, DropReason> => {
  if (items.length === 0) return Result.succeed({ reply: Option.none(), finishReason: Option.none() })

  const first = items[0]

  if (!Wire.isJsonObject(first) || !Array.isArray(first["parts"])) return Result.fail("malformed_messages")

  const finishReason = Predicate.isString(first["finish_reason"]) && first["finish_reason"].trim() !== ""
    ? Option.some(first["finish_reason"])
    : Option.none()

  if (first["parts"].length === 0) return Result.succeed({ reply: Option.none(), finishReason })

  const assistant = parseAssistantParts(first["parts"])

  if (Result.isFailure(assistant)) return Result.fail(assistant.failure)

  const reply = Normalize.hasAssistantPayload(assistant.success) ? Option.some(assistant.success) : Option.none()

  return Result.succeed({ reply, finishReason })
}

const extract = (
  span: Otlp.Span,
  attrs: Schema.JsonObject,
  context: TraceContext
): Option.Option<Result.Result<ExtractedCall, DropReason>> => {
  const hasInput = Object.hasOwn(attrs, "gen_ai.input.messages")
  const hasOutput = Object.hasOwn(attrs, "gen_ai.output.messages")

  if (!hasInput && !hasOutput) return Option.none()

  const decoded = Option.getOrElse(decodeGenAiAttrs(attrs), (): typeof GenAiAttrs.Type => ({}))
  const opName = decoded["gen_ai.operation.name"]

  if (opName !== undefined && !LLM_GEN_AI_OPERATIONS.has(opName.toLowerCase())) return Option.none()

  const systemMessage = parseSystemInstructions(
    Object.hasOwn(attrs, "gen_ai.system_instructions"),
    Option.fromUndefinedOr(decoded["gen_ai.system_instructions"])
  )

  if (Result.isFailure(systemMessage)) return Option.some(Result.fail(systemMessage.failure))

  const messages: Array<Message.Message> = []

  if (Option.isSome(systemMessage.success)) messages.push(systemMessage.success.value)

  if (hasInput) {
    const rawInput = decoded["gen_ai.input.messages"]

    if (rawInput === undefined) return Option.some(Result.fail("malformed_messages"))

    const parsedInput = parseInputMessages(rawInput)

    if (Result.isFailure(parsedInput)) return Option.some(Result.fail(parsedInput.failure))

    for (const msg of parsedInput.success) messages.push(msg)
  }

  let output: ParsedOutput = { reply: Option.none(), finishReason: Option.none() }

  if (hasOutput) {
    const rawOutput = decoded["gen_ai.output.messages"]

    if (rawOutput === undefined) return Option.some(Result.fail("malformed_messages"))

    const parsedOutput = parseOutputMessages(rawOutput)

    if (Result.isFailure(parsedOutput)) return Option.some(Result.fail(parsedOutput.failure))

    output = parsedOutput.success
  }

  if (messages.length === 0 && Option.isNone(output.reply)) {
    return Option.some(Result.fail("missing_content"))
  }

  const toolsCaptured = decoded["gen_ai.tool.definitions"] !== undefined

  const tools = decoded["gen_ai.tool.definitions"] !== undefined
    ? Normalize.normalizeTools(decoded["gen_ai.tool.definitions"])
    : []

  const model = Option.fromUndefinedOr(decoded["gen_ai.response.model"] ?? decoded["gen_ai.request.model"])

  const sampling = Normalize.samplingFromInput(Wire.compact<Normalize.SamplingInput>({
    temperature: decoded["gen_ai.request.temperature"],
    top_p: decoded["gen_ai.request.top_p"],
    top_k: decoded["gen_ai.request.top_k"],
    max_tokens: decoded["gen_ai.request.max_tokens"],
    stop_sequences: decoded["gen_ai.request.stop_sequences"],
    seed: decoded["gen_ai.request.seed"]
  }))

  const usage = Normalize.buildUsage({
    promptTokens: Option.fromUndefinedOr(decoded["gen_ai.usage.input_tokens"]),
    completionTokens: Option.fromUndefinedOr(decoded["gen_ai.usage.output_tokens"]),
    cachedInputTokens: Option.fromUndefinedOr(
      decoded["gen_ai.usage.cache_read.input_tokens"] ??
        decoded["gen_ai.usage.details.cache_read_tokens"]
    ),
    reasoningTokens: Option.fromUndefinedOr(
      decoded["gen_ai.usage.reasoning.output_tokens"] ??
        decoded["gen_ai.usage.reasoning_tokens"] ??
        decoded["gen_ai.usage.details.reasoning_tokens"]
    ),
    cost: Option.fromUndefinedOr(decoded["gen_ai.usage.cost_usd"] ?? decoded["operation.cost"]),
    inputIncludesCacheRead: true,
    outputExcludesReasoning: false
  })

  const error = Normalize.spanError(span, attrs)

  const rawFinishReason = Option.orElse(
    Normalize.firstNonEmptyString(Option.fromUndefinedOr(decoded["gen_ai.response.finish_reasons"])),
    () => output.finishReason
  )

  const finishReason = Normalize.normalizeFinishReason(rawFinishReason, output.reply, Option.isSome(error))

  const time = Normalize.timeSpanFromNanos(
    Option.fromUndefinedOr(span.startTimeUnixNano),
    Option.fromUndefinedOr(span.endTimeUnixNano)
  )

  return Option.some(Result.succeed(Normalize.buildExtractedCall({
    externalSpanId: Normalize.externalSpanIdOf(span),
    traceKey: context.traceKey,
    messages,
    reply: output.reply,
    tools,
    toolsCaptured,
    model,
    sampling,
    finishReason,
    usage,
    time,
    error,
    firstTokenMs: Option.fromUndefinedOr(decoded["gen_ai.client.operation.time_to_first_chunk"]),
    at: Normalize.spanAt(span),
    session: context.session,
    endUser: context.endUser,
    labels: context.labels
  })))
}

const classifyUnmatched = (attrs: Schema.JsonObject): Option.Option<UnmatchedSpan> =>
  Option.flatMap(decodeClassifyAttrs(attrs), (decoded) => {
    if (decoded["gen_ai.operation.name"] !== undefined) {
      return Option.some(
        LLM_GEN_AI_OPERATIONS.has(decoded["gen_ai.operation.name"].toLowerCase())
          ? "missing_content"
          : "not_llm_span"
      )
    }

    if (decoded["gen_ai.request.model"] !== undefined || decoded["gen_ai.response.model"] !== undefined) {
      return Option.some("fallback_missing_content")
    }

    return Option.none()
  })

const extractContext = (attrs: Schema.JsonObject): SpanContextContribution => {
  const decoded = Option.getOrElse(decodeContextAttrs(attrs), (): typeof GenAiContextAttrs.Type => ({}))

  return {
    session: Option.map(
      Option.fromUndefinedOr(decoded["gen_ai.conversation.id"]),
      (id): Session => ({ id, via: "gen_ai.conversation.id" })
    ),
    endUser: Option.none(),
    labels: []
  }
}

export const adapter: SpanAdapter = { extract, classifyUnmatched, extractContext }

import { type Message, type Sampling, Tool, type Usage, Wire } from "@measuredintelligence/evals-core/schemas"
import { Match, Option, Predicate, Result, Schema, Struct } from "effect"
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
import * as Otlp from "../Otlp.ts"

const GenAiEventName = Schema.Literals([
  "gen_ai.system.message",
  "gen_ai.user.message",
  "gen_ai.assistant.message",
  "gen_ai.tool.message",
  "gen_ai.choice"
])

const isGenAiEventName = Schema.is(GenAiEventName)

const normalizePromptRole = (raw: string): Option.Option<Message.Role> =>
  Match.value(raw.toLowerCase()).pipe(
    Match.when("system", (): Option.Option<Message.Role> => Option.some("system")),
    Match.when("developer", (): Option.Option<Message.Role> => Option.some("system")),
    Match.when("user", (): Option.Option<Message.Role> => Option.some("user")),
    Match.when("assistant", (): Option.Option<Message.Role> => Option.some("assistant")),
    Match.when("tool", (): Option.Option<Message.Role> => Option.some("tool")),
    Match.when("function", (): Option.Option<Message.Role> => Option.some("tool")),
    Match.orElse((): Option.Option<Message.Role> => Option.none())
  )

const PROMPT_INDEX_RE = /^gen_ai\.prompt\.(\d+)\.(.+)$/

const COMPLETION_INDEX_RE = /^gen_ai\.completion\.(\d+)\.(.+)$/

const TOOL_CALL_INDEX_RE = /^tool_calls\.(\d+)\.(.+)$/

const FUNCTION_INDEX_RE = /^llm\.request\.functions\.(\d+)\.(.+)$/

const OpenLLMetryContextAttrs = Schema.Struct({
  "traceloop.association.properties.session_id": Normalize.soft(Normalize.TrimmedSessionId),
  "langsmith.metadata.session_id": Normalize.soft(Normalize.TrimmedSessionId),
  "langsmith.trace.session_id": Normalize.soft(Normalize.TrimmedSessionId),
  "traceloop.association.properties.user_id": Normalize.soft(Normalize.TrimmedEndUserId),
  "langsmith.metadata.user_id": Normalize.soft(Normalize.TrimmedEndUserId)
})

const decodeOpenLLMetryContextAttrs = Schema.decodeUnknownOption(OpenLLMetryContextAttrs)

const LangSmithUsageMetadata = Schema.Struct({
  input_tokens: Normalize.soft(Normalize.FiniteCoerced),
  output_tokens: Normalize.soft(Normalize.FiniteCoerced),
  input_token_details: Normalize.soft(Schema.Struct({ cache_read: Normalize.soft(Normalize.FiniteCoerced) })),
  output_token_details: Normalize.soft(Schema.Struct({ reasoning: Normalize.soft(Normalize.FiniteCoerced) }))
})

const CompletionUsageContainer = Schema.Struct({
  usage_metadata: Normalize.soft(Normalize.jsonOrJsonString(LangSmithUsageMetadata))
})

const decodeCompletionUsageContainer = Schema.decodeUnknownOption(CompletionUsageContainer)

const decodeSamplingInput = Schema.decodeUnknownOption(Normalize.SamplingInput)

const SpanKindAttrs = Schema.Struct({
  "traceloop.span.kind": Normalize.soft(Normalize.TrimmedNonEmpty),
  "langsmith.span.kind": Normalize.soft(Normalize.TrimmedNonEmpty)
})

type SpanKindAttrs = typeof SpanKindAttrs.Type

const ClassifyAttrs = SpanKindAttrs.mapFields(
  Struct.assign({
    "langsmith.metadata.ls_model_name": Normalize.soft(Normalize.TrimmedNonEmpty),
    "llm.system": Normalize.soft(Normalize.TrimmedNonEmpty),
    "gen_ai.system": Normalize.soft(Normalize.TrimmedNonEmpty)
  })
)

const decodeClassifyAttrs = Schema.decodeUnknownOption(ClassifyAttrs)

const OpenLLMetryAttrs = SpanKindAttrs.mapFields(
  Struct.assign({
    "gen_ai.prompt": Normalize.soft(Normalize.VendorJson),
    "gen_ai.completion": Normalize.soft(Normalize.VendorJson),
    "gen_ai.tool.definitions": Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json))),
    "gen_ai.response.model": Normalize.soft(Normalize.TrimmedModelName),
    "gen_ai.request.model": Normalize.soft(Normalize.TrimmedModelName),
    "langsmith.metadata.ls_model_name": Normalize.soft(Normalize.TrimmedModelName),
    "langsmith.metadata.usage_metadata": Normalize.soft(Normalize.jsonOrJsonString(LangSmithUsageMetadata)),
    "langsmith.metadata.ls_temperature": Normalize.soft(Normalize.FiniteCoerced),
    "langsmith.metadata.ls_max_tokens": Normalize.soft(Normalize.RoundedInt),
    "langsmith.metadata.ls_top_p": Normalize.soft(Normalize.FiniteCoerced),
    "langsmith.metadata.ls_stop": Normalize.soft(Normalize.StringArrayCoerced),
    "gen_ai.usage.input_tokens": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.usage.prompt_tokens": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.usage.output_tokens": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.usage.completion_tokens": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.usage.cache_read.input_tokens": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.usage.cache_read_input_tokens": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.usage.reasoning.output_tokens": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.usage.reasoning_tokens": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.usage.cost_usd": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.usage.cost": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.request.temperature": Normalize.soft(Normalize.FiniteCoerced),
    "llm.request.temperature": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.request.top_p": Normalize.soft(Normalize.FiniteCoerced),
    "llm.request.top_p": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.request.top_k": Normalize.soft(Normalize.RoundedInt),
    "llm.request.top_k": Normalize.soft(Normalize.RoundedInt),
    "gen_ai.request.max_tokens": Normalize.soft(Normalize.RoundedInt),
    "llm.request.max_tokens": Normalize.soft(Normalize.RoundedInt),
    "gen_ai.request.stop_sequences": Normalize.soft(Normalize.StringArrayCoerced),
    "llm.request.stop_sequences": Normalize.soft(Normalize.StringArrayCoerced),
    "gen_ai.request.seed": Normalize.soft(Normalize.IntCoerced),
    "llm.request.seed": Normalize.soft(Normalize.IntCoerced),
    "gen_ai.request.presence_penalty": Normalize.soft(Normalize.FiniteCoerced),
    "llm.request.presence_penalty": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.request.frequency_penalty": Normalize.soft(Normalize.FiniteCoerced),
    "llm.request.frequency_penalty": Normalize.soft(Normalize.FiniteCoerced),
    "gen_ai.response.finish_reasons": Normalize.soft(Normalize.StringArrayCoerced)
  })
)

type OpenLLMetryAttrs = typeof OpenLLMetryAttrs.Type

const decodeOpenLLMetryAttrs = Schema.decodeUnknownOption(OpenLLMetryAttrs)

const TypedBlock = Wire.loose({
  type: Schema.String
})

const TypedBlockContent = Schema.Struct({
  content: Normalize.jsonOrJsonString(Schema.Array(TypedBlock).check(Schema.isMinLength(1)))
})

const decodeTypedBlockContent = Schema.decodeUnknownOption(TypedBlockContent)

const IndexedToolCallBucket = Schema.Struct({
  id: Normalize.soft(Normalize.TrimmedNonEmpty),
  type: Normalize.soft(Schema.String),
  name: Normalize.soft(Normalize.TrimmedNonEmpty),
  "function.name": Normalize.soft(Normalize.TrimmedNonEmpty),
  arguments: Schema.optionalKey(Schema.Json),
  "function.arguments": Schema.optionalKey(Schema.Json)
})

const decodeIndexedToolCallBucket = Schema.decodeUnknownOption(IndexedToolCallBucket)

const IndexedMessageBucket = Schema.Struct({
  role: Normalize.soft(Normalize.TrimmedNonEmpty),
  content: Schema.optionalKey(Schema.Json),
  tool_call_id: Normalize.soft(Normalize.TrimmedNonEmpty),
  name: Normalize.soft(Normalize.TrimmedNonEmpty),
  reasoning_content: Normalize.soft(Schema.String),
  reasoning: Normalize.soft(Schema.String)
})

type IndexedMessageBucket = typeof IndexedMessageBucket.Type

const decodeIndexedMessageBucket = Schema.decodeUnknownOption(IndexedMessageBucket)

const IndexedCompletionBucket = Schema.Struct({
  content: Schema.optionalKey(Schema.Json),
  finish_reason: Normalize.soft(Normalize.TrimmedNonEmpty),
  reasoning_content: Normalize.soft(Schema.String),
  reasoning: Normalize.soft(Schema.String)
})

type IndexedCompletionBucket = typeof IndexedCompletionBucket.Type

const decodeIndexedCompletionBucket = Schema.decodeUnknownOption(IndexedCompletionBucket)

const IndexedFunctionBucket = Schema.Struct({
  name: Normalize.soft(Normalize.TrimmedNonEmpty),
  description: Normalize.soft(Schema.String),
  parameters: Normalize.soft(Normalize.jsonOrJsonString(Schema.JsonObject)),
  input_schema: Normalize.soft(Normalize.jsonOrJsonString(Schema.JsonObject))
})

const decodeIndexedFunctionBucket = Schema.decodeUnknownOption(IndexedFunctionBucket)

const EventToolCallFunction = Schema.Struct({
  name: Normalize.soft(Normalize.TrimmedNonEmpty),
  arguments: Schema.optionalKey(Schema.Json)
})

const EventToolCall = Schema.Struct({
  id: Normalize.soft(Normalize.TrimmedNonEmpty),
  type: Normalize.soft(Schema.String),
  name: Normalize.soft(Normalize.TrimmedNonEmpty),
  arguments: Schema.optionalKey(Schema.Json),
  function: Normalize.soft(EventToolCallFunction)
})

const decodeEventToolCall = Schema.decodeUnknownOption(EventToolCall)

const ChoiceMessage = Schema.Struct({
  content: Schema.optionalKey(Schema.Json),
  tool_calls: Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json))),
  reasoning_content: Normalize.soft(Schema.String),
  reasoning: Normalize.soft(Schema.String)
})

type ChoiceMessage = typeof ChoiceMessage.Type

const decodeChoiceMessage = Schema.decodeUnknownOption(ChoiceMessage)

const ToolEventAttrs = Schema.Struct({
  id: Normalize.soft(Normalize.TrimmedNonEmpty),
  tool_call_id: Normalize.soft(Normalize.TrimmedNonEmpty),
  content: Schema.optionalKey(Schema.Json),
  name: Normalize.soft(Normalize.TrimmedNonEmpty)
})

type ToolEventAttrs = typeof ToolEventAttrs.Type

const decodeToolEventAttrs = Schema.decodeUnknownOption(ToolEventAttrs)

const ChoiceEventAttrs = Schema.Struct({
  index: Normalize.soft(Normalize.IntCoerced.check(Schema.isGreaterThanOrEqualTo(0))),
  finish_reason: Normalize.soft(Normalize.TrimmedNonEmpty),
  message: Normalize.soft(Normalize.jsonOrJsonString(ChoiceMessage)),
  content: Schema.optionalKey(Schema.Json),
  tool_calls: Normalize.soft(Normalize.jsonOrJsonString(Schema.Array(Schema.Json))),
  reasoning_content: Normalize.soft(Schema.String),
  reasoning: Normalize.soft(Schema.String)
})

type ChoiceEventAttrs = typeof ChoiceEventAttrs.Type

const decodeChoiceEventAttrs = Schema.decodeUnknownOption(ChoiceEventAttrs)

const hasIndexedMessages = (attrs: Schema.JsonObject): boolean => {
  for (const key of Object.keys(attrs)) {
    if (PROMPT_INDEX_RE.test(key) || COMPLETION_INDEX_RE.test(key)) return true
  }

  return false
}

const hasGenAiEvents = (events: ReadonlyArray<Otlp.Event>): boolean =>
  events.some((event) => isGenAiEventName(event.name))

const isNonLlmKind = (decoded: SpanKindAttrs): boolean => {
  const traceloop = decoded["traceloop.span.kind"]
  const langsmith = decoded["langsmith.span.kind"]

  return (traceloop !== undefined && traceloop.toLowerCase() !== "llm") ||
    (langsmith !== undefined && langsmith.toLowerCase() !== "llm")
}

const isExplicitLlmKind = (decoded: SpanKindAttrs): boolean =>
  !isNonLlmKind(decoded) &&
  (
    decoded["traceloop.span.kind"]?.toLowerCase() === "llm" ||
    decoded["langsmith.span.kind"]?.toLowerCase() === "llm"
  )

const isOpenLLMetrySpan = (
  span: Otlp.Span,
  attrs: Schema.JsonObject,
  decoded: OpenLLMetryAttrs
): boolean => {
  if (isNonLlmKind(decoded)) return false

  return hasIndexedMessages(attrs) ||
    Object.hasOwn(attrs, "gen_ai.prompt") ||
    Object.hasOwn(attrs, "gen_ai.completion") ||
    hasGenAiEvents(span.events)
}

interface ParsedMessages {
  readonly messages: ReadonlyArray<Message.Message>
  readonly reply: Option.Option<Message.Assistant>
  readonly finishReason: Option.Option<string>
  readonly tools: ReadonlyArray<Tool.Tool>
  readonly toolsCaptured: boolean
}

const rawTextOfJson = (value: Schema.Json): string => {
  if (Predicate.isString(value)) return value

  if (value === null) return ""

  if (Predicate.isBoolean(value)) return String(value)

  if (Predicate.isNumber(value)) return Number.isFinite(value) ? String(value) : ""

  return JSON.stringify(value)
}

const hasToolArgumentValue = (value: Schema.Json): boolean =>
  value !== null && (!Predicate.isString(value) || value.trim() !== "")

const pickToolArguments = (
  primary: Option.Option<Schema.Json>,
  fallback: Option.Option<Schema.Json>
): Option.Option<Schema.Json> =>
  Option.orElse(
    Option.filter(primary, hasToolArgumentValue),
    () => Option.filter(fallback, hasToolArgumentValue)
  )

const pickReasoning = (
  primary: Option.Option<string>,
  fallback: Option.Option<string>
): Option.Option<string> =>
  Option.orElse(
    Option.filter(primary, (value) => value !== ""),
    () => Option.filter(fallback, (value) => value !== "")
  )

const buildAssistantReply = (
  rawContent: Option.Option<Schema.Json>,
  explicitToolCalls: ReadonlyArray<Message.ToolCall>,
  explicitReasoning: Option.Option<string>
): Option.Option<Message.Assistant> => {
  const blockContent = Option.flatMap(rawContent, (content) => decodeTypedBlockContent({ content }))

  if (Option.isSome(blockContent)) {
    const parsed = Normalize.parseVendorOutput(blockContent.value.content).reply
    const base = Option.getOrUndefined(parsed)
    const explicitIds = new Set(explicitToolCalls.map((tc) => tc.id))

    const combinedToolCalls = [
      ...explicitToolCalls,
      ...(base?.tool_calls ?? []).filter((tc) => tc.id === "" || !explicitIds.has(tc.id))
    ]

    const reasoning = Option.orElse(
      Option.filter(Option.fromUndefinedOr(base?.reasoning_content), (value) => value !== ""),
      () => explicitReasoning
    )

    const merged = Wire.compact<Message.Assistant>({
      role: "assistant",
      content: base?.content,
      reasoning_content: Option.getOrUndefined(reasoning),
      tool_calls: combinedToolCalls.length > 0 ? combinedToolCalls : undefined,
      provider_state: base?.provider_state
    })

    return Normalize.hasAssistantPayload(merged) ? Option.some(merged) : Option.none()
  }

  const text = Option.match(rawContent, {
    onNone: () => "",
    onSome: rawTextOfJson
  })

  const reasoning = Option.getOrUndefined(explicitReasoning)

  if (text === "" && reasoning === undefined && explicitToolCalls.length === 0) return Option.none()

  return Option.some(Wire.compact<Message.Assistant>({
    role: "assistant",
    content: text === "" ? undefined : text,
    reasoning_content: reasoning,
    tool_calls: explicitToolCalls.length === 0 ? undefined : explicitToolCalls
  }))
}

const parseIndexedToolCalls = (
  fields: Schema.JsonObject
): Result.Result<ReadonlyArray<Message.ToolCall>, DropReason> => {
  const buckets = Normalize.collectIndexed(fields, TOOL_CALL_INDEX_RE)
  const calls: Array<Message.ToolCall> = []

  for (const [idx, rawBucket] of buckets.entries()) {
    const decoded = decodeIndexedToolCallBucket(rawBucket)

    if (Option.isNone(decoded)) continue

    const bucket = decoded.value
    const name = bucket.name ?? bucket["function.name"]

    if (name === undefined) continue

    const id = bucket.id ?? `call_${idx}`
    const callType: "function" | "custom" = bucket.type === "custom" ? "custom" : "function"

    const rawArgs = pickToolArguments(
      Option.fromUndefinedOr(bucket["function.arguments"]),
      Option.fromUndefinedOr(bucket.arguments)
    )

    const argsResult = Normalize.normalizeToolArguments(rawArgs)

    if (Result.isFailure(argsResult)) return Result.fail("malformed_tool_arguments")

    calls.push(Wire.compact<Message.ToolCall>({
      id,
      type: callType,
      name: Tool.Name.make(name),
      arguments: argsResult.success
    }))
  }

  return Result.succeed(calls)
}

const parseIndexedBlockContent = (
  role: Message.Role,
  fields: Schema.JsonObject,
  decoded: IndexedMessageBucket,
  toolNames: Map<string, Tool.Name>
): Option.Option<Result.Result<ReadonlyArray<Message.Message>, DropReason>> =>
  Option.flatMap(decodeTypedBlockContent(fields), (blockContent) => {
    const candidate = Wire.compact<Schema.JsonObject>({
      role,
      content: blockContent.content,
      tool_call_id: decoded.tool_call_id,
      name: decoded.name
    })

    const vendorParsed = Normalize.parseVendorMessageArray([candidate], Option.none())

    if (Result.isSuccess(vendorParsed)) {
      const enriched = vendorParsed.success.map((msg): Message.Message => {
        if (msg.role === "assistant") {
          for (const tc of msg.tool_calls ?? []) {
            if (tc.id !== "") toolNames.set(tc.id, tc.name)
          }

          return msg
        }

        if (msg.role === "tool" && msg.name == null && msg.tool_call_id !== "") {
          const inferred = toolNames.get(msg.tool_call_id)

          return inferred !== undefined ? { ...msg, name: inferred } : msg
        }

        return msg
      })

      return Option.some(Result.succeed(enriched))
    }

    return vendorParsed.failure === "unsupported_content"
      ? Option.some(Result.fail("unsupported_content"))
      : Option.none()
  })

const parseIndexedMessage = (
  fields: Schema.JsonObject,
  toolNames: Map<string, Tool.Name>
): Result.Result<ReadonlyArray<Message.Message>, DropReason> => {
  const toolCallsResult = parseIndexedToolCalls(fields)

  if (Result.isFailure(toolCallsResult)) return Result.fail(toolCallsResult.failure)

  const toolCalls = toolCallsResult.success
  const decoded = Option.getOrElse(decodeIndexedMessageBucket(fields), (): IndexedMessageBucket => ({}))

  const explicitRole = Option.map(Option.fromUndefinedOr(decoded.role), normalizePromptRole)

  if (Option.isSome(explicitRole) && Option.isNone(explicitRole.value)) {
    return Result.fail("malformed_messages")
  }

  const explicitReasoning = pickReasoning(
    Option.fromUndefinedOr(decoded.reasoning_content),
    Option.fromUndefinedOr(decoded.reasoning)
  )

  if (
    Option.isNone(explicitRole) &&
    decoded.content === undefined &&
    decoded.tool_call_id === undefined &&
    Option.isNone(explicitReasoning) &&
    toolCalls.length === 0
  ) {
    return Result.succeed([])
  }

  const role: Message.Role = Option.getOrElse(
    Option.flatten(explicitRole),
    (): Message.Role =>
      decoded.tool_call_id !== undefined
        ? "tool"
        : toolCalls.length > 0 || Option.isSome(explicitReasoning)
        ? "assistant"
        : "user"
  )

  return Match.value(role).pipe(
    Match.when("assistant", (): Result.Result<ReadonlyArray<Message.Message>, DropReason> => {
      const assistant = Option.getOrElse(
        buildAssistantReply(Option.fromUndefinedOr(decoded.content), toolCalls, explicitReasoning),
        (): Message.Assistant => ({ role: "assistant" })
      )

      for (const tc of assistant.tool_calls ?? []) {
        if (tc.id !== "") toolNames.set(tc.id, tc.name)
      }

      return Result.succeed([assistant])
    }),
    Match.when(
      "system",
      (): Result.Result<ReadonlyArray<Message.Message>, DropReason> =>
        Option.getOrElse(parseIndexedBlockContent("system", fields, decoded, toolNames), () => {
          const text = decoded.content !== undefined ? rawTextOfJson(decoded.content) : ""

          return Result.succeed([{ role: "system", content: text }])
        })
    ),
    Match.when(
      "tool",
      (): Result.Result<ReadonlyArray<Message.Message>, DropReason> =>
        Option.getOrElse(parseIndexedBlockContent("tool", fields, decoded, toolNames), () => {
          const text = decoded.content !== undefined ? rawTextOfJson(decoded.content) : ""
          const callId = decoded.tool_call_id ?? ""

          const resolvedName = decoded.name !== undefined
            ? Tool.Name.make(decoded.name)
            : callId !== ""
            ? toolNames.get(callId)
            : undefined

          return Result.succeed([Wire.compact<Message.Tool>({
            role: "tool",
            tool_call_id: callId,
            content: text,
            name: resolvedName
          })])
        })
    ),
    Match.when(
      "user",
      (): Result.Result<ReadonlyArray<Message.Message>, DropReason> =>
        Option.getOrElse(parseIndexedBlockContent("user", fields, decoded, toolNames), () => {
          const text = decoded.content !== undefined ? rawTextOfJson(decoded.content) : ""

          return Result.succeed([{ role: "user", content: text }])
        })
    ),
    Match.exhaustive
  )
}

const parseIndexedCompletion = (
  fields: Schema.JsonObject
): Result.Result<
  { readonly reply: Option.Option<Message.Assistant>; readonly finishReason: Option.Option<string> },
  DropReason
> => {
  const decoded = Option.getOrElse(decodeIndexedCompletionBucket(fields), (): IndexedCompletionBucket => ({}))
  const finishReason = Option.fromUndefinedOr(decoded.finish_reason)
  const toolCallsResult = parseIndexedToolCalls(fields)

  if (Result.isFailure(toolCallsResult)) return Result.fail(toolCallsResult.failure)

  const explicitReasoning = pickReasoning(
    Option.fromUndefinedOr(decoded.reasoning_content),
    Option.fromUndefinedOr(decoded.reasoning)
  )

  const reply = buildAssistantReply(
    Option.fromUndefinedOr(decoded.content),
    toolCallsResult.success,
    explicitReasoning
  )

  return Result.succeed({ reply, finishReason })
}

const parseIndexedAttributes = (
  attrs: Schema.JsonObject
): Result.Result<ParsedMessages, DropReason> => {
  const promptBuckets = Normalize.collectIndexed(attrs, PROMPT_INDEX_RE)
  const completionBuckets = Normalize.collectIndexed(attrs, COMPLETION_INDEX_RE)
  const toolNames = new Map<string, Tool.Name>()
  const messages: Array<Message.Message> = []

  for (const fields of promptBuckets) {
    const parsed = parseIndexedMessage(fields, toolNames)

    if (Result.isFailure(parsed)) return Result.fail(parsed.failure)

    for (const msg of parsed.success) messages.push(msg)
  }

  let reply: Option.Option<Message.Assistant> = Option.none()
  let finishReason: Option.Option<string> = Option.none()
  const primary = completionBuckets[0]

  if (primary !== undefined) {
    const parsed = parseIndexedCompletion(primary)

    if (Result.isFailure(parsed)) return Result.fail(parsed.failure)

    reply = parsed.success.reply
    finishReason = parsed.success.finishReason
  }

  return Result.succeed({ messages, reply, finishReason, tools: [], toolsCaptured: false })
}

const parseJsonToolCalls = (
  raw: ReadonlyArray<Schema.Json>
): Result.Result<ReadonlyArray<Message.ToolCall>, DropReason> => {
  const calls: Array<Message.ToolCall> = []

  for (let idx = 0; idx < raw.length; idx += 1) {
    const decoded = decodeEventToolCall(raw[idx])

    if (Option.isNone(decoded)) continue

    const entry = decoded.value
    const fn = entry.function
    const name = fn?.name ?? entry.name

    if (name === undefined) continue

    const id = entry.id ?? `call_${idx}`
    const callType: "function" | "custom" = entry.type === "custom" ? "custom" : "function"

    const argsRaw = pickToolArguments(
      Option.fromUndefinedOr(fn?.arguments),
      Option.fromUndefinedOr(entry.arguments)
    )

    const argsResult = Normalize.normalizeToolArguments(argsRaw)

    if (Result.isFailure(argsResult)) return Result.fail("malformed_tool_arguments")

    calls.push(Wire.compact<Message.ToolCall>({
      id,
      type: callType,
      name: Tool.Name.make(name),
      arguments: argsResult.success
    }))
  }

  return Result.succeed(calls)
}

const parseEventAssistant = (
  msg: ChoiceMessage
): Result.Result<Option.Option<Message.Assistant>, DropReason> => {
  const toolCallsResult = msg.tool_calls !== undefined
    ? parseJsonToolCalls(msg.tool_calls)
    : Result.succeed<ReadonlyArray<Message.ToolCall>>([])

  if (Result.isFailure(toolCallsResult)) return Result.fail(toolCallsResult.failure)

  const explicitReasoning = pickReasoning(
    Option.fromUndefinedOr(msg.reasoning_content),
    Option.fromUndefinedOr(msg.reasoning)
  )

  return Result.succeed(
    buildAssistantReply(Option.fromUndefinedOr(msg.content), toolCallsResult.success, explicitReasoning)
  )
}

const parseSpanEvents = (
  events: ReadonlyArray<Otlp.Event>
): Result.Result<ParsedMessages, DropReason> => {
  const toolNames = new Map<string, Tool.Name>()
  const messages: Array<Message.Message> = []
  let reply: Option.Option<Message.Assistant> = Option.none()
  let finishReason: Option.Option<string> = Option.none()
  let chosenIndex = Number.POSITIVE_INFINITY

  for (const event of events) {
    const eventName = event.name

    if (!isGenAiEventName(eventName)) continue

    const eventAttrs = Otlp.attributesAsJson(event.attributes)

    const failure = Match.value(eventName).pipe(
      Match.when("gen_ai.system.message", (): Option.Option<DropReason> => {
        const content = eventAttrs["content"] !== undefined ? rawTextOfJson(eventAttrs["content"]) : ""
        messages.push({ role: "system", content })

        return Option.none()
      }),
      Match.when("gen_ai.user.message", (): Option.Option<DropReason> => {
        const content = eventAttrs["content"] !== undefined ? rawTextOfJson(eventAttrs["content"]) : ""
        messages.push({ role: "user", content })

        return Option.none()
      }),
      Match.when("gen_ai.assistant.message", (): Option.Option<DropReason> => {
        const decoded = Option.getOrElse(decodeChoiceMessage(eventAttrs), (): ChoiceMessage => ({}))
        const parsed = parseEventAssistant(decoded)

        if (Result.isFailure(parsed)) return Option.some(parsed.failure)

        const assistant = Option.getOrElse(parsed.success, (): Message.Assistant => ({ role: "assistant" }))

        for (const tc of assistant.tool_calls ?? []) {
          if (tc.id !== "") toolNames.set(tc.id, tc.name)
        }

        messages.push(assistant)

        return Option.none()
      }),
      Match.when("gen_ai.tool.message", (): Option.Option<DropReason> => {
        const decoded = Option.getOrElse(decodeToolEventAttrs(eventAttrs), (): ToolEventAttrs => ({}))
        const callId = decoded.id ?? decoded.tool_call_id ?? ""
        const content = decoded.content !== undefined ? rawTextOfJson(decoded.content) : ""

        const resolvedName = decoded.name !== undefined
          ? Tool.Name.make(decoded.name)
          : callId !== ""
          ? toolNames.get(callId)
          : undefined

        messages.push(Wire.compact<Message.Tool>({
          role: "tool",
          tool_call_id: callId,
          content,
          name: resolvedName
        }))

        return Option.none()
      }),
      Match.when("gen_ai.choice", (): Option.Option<DropReason> => {
        const decoded = Option.getOrElse(decodeChoiceEventAttrs(eventAttrs), (): ChoiceEventAttrs => ({}))

        if (Object.hasOwn(eventAttrs, "index") && decoded.index === undefined) return Option.none()

        const idx = decoded.index ?? 0

        if (idx >= chosenIndex) return Option.none()

        chosenIndex = idx
        finishReason = Option.fromUndefinedOr(decoded.finish_reason)

        const target: ChoiceMessage = decoded.message !== undefined
          ? decoded.message
          : Wire.compact<ChoiceMessage>({
            content: decoded.content,
            tool_calls: decoded.tool_calls,
            reasoning_content: decoded.reasoning_content,
            reasoning: decoded.reasoning
          })

        const parsed = parseEventAssistant(target)

        if (Result.isFailure(parsed)) return Option.some(parsed.failure)

        reply = parsed.success

        return Option.none()
      }),
      Match.exhaustive
    )

    if (Option.isSome(failure)) return Result.fail(failure.value)
  }

  return Result.succeed({ messages, reply, finishReason, tools: [], toolsCaptured: false })
}

const parseMessagesAndReply = (
  span: Otlp.Span,
  attrs: Schema.JsonObject,
  decoded: OpenLLMetryAttrs
): Result.Result<ParsedMessages, DropReason> => {
  let messages: ReadonlyArray<Message.Message> = []
  let reply: Option.Option<Message.Assistant> = Option.none()
  let finishReason: Option.Option<string> = Option.none()
  let tools: ReadonlyArray<Tool.Tool> = []
  let toolsCaptured = false

  if (hasIndexedMessages(attrs)) {
    const indexed = parseIndexedAttributes(attrs)

    if (Result.isFailure(indexed)) return Result.fail(indexed.failure)

    messages = indexed.success.messages
    reply = indexed.success.reply
    finishReason = indexed.success.finishReason
  }

  if ((messages.length === 0 || Option.isNone(reply)) && hasGenAiEvents(span.events)) {
    const fromEvents = parseSpanEvents(span.events)

    if (Result.isFailure(fromEvents)) return Result.fail(fromEvents.failure)

    const hadIndexedMessages = messages.length > 0

    if (!hadIndexedMessages && fromEvents.success.messages.length > 0) {
      messages = fromEvents.success.messages
    }

    if (Option.isNone(reply)) {
      if (Option.isSome(fromEvents.success.reply)) {
        reply = fromEvents.success.reply
      } else if (hadIndexedMessages) {
        const lastEventMsg = fromEvents.success.messages.at(-1)

        if (lastEventMsg?.role === "assistant" && Normalize.hasAssistantPayload(lastEventMsg)) {
          reply = Option.some(lastEventMsg)
        }
      }
    }

    finishReason = Option.orElse(finishReason, () => fromEvents.success.finishReason)
  }

  if (messages.length === 0 && decoded["gen_ai.prompt"] !== undefined) {
    const prompt = Normalize.parseVendorInput(decoded["gen_ai.prompt"])

    if (Result.isFailure(prompt)) return Result.fail(prompt.failure)

    messages = prompt.success.messages
    tools = prompt.success.tools
    toolsCaptured = prompt.success.toolsCaptured
  }

  if (Option.isNone(reply) && decoded["gen_ai.completion"] !== undefined) {
    const completion = Normalize.parseVendorOutput(decoded["gen_ai.completion"])
    reply = completion.reply
    finishReason = Option.orElse(finishReason, () => completion.finishReason)
  }

  return Result.succeed({ messages, reply, finishReason, tools, toolsCaptured })
}

interface ParsedTools {
  readonly tools: ReadonlyArray<Tool.Tool>
  readonly toolsCaptured: boolean
}

const parseIndexedTools = (attrs: Schema.JsonObject): ParsedTools => {
  const buckets = Normalize.collectIndexed(attrs, FUNCTION_INDEX_RE)

  if (buckets.length === 0) return { tools: [], toolsCaptured: false }

  const tools: Array<Tool.Tool> = []

  for (const rawBucket of buckets) {
    const decoded = decodeIndexedFunctionBucket(rawBucket)

    if (Option.isNone(decoded) || decoded.value.name === undefined) continue

    const tool = Normalize.normalizeTool(Wire.compact<Schema.JsonObject>({
      type: "function",
      name: decoded.value.name,
      description: decoded.value.description ?? "",
      parameters: decoded.value.parameters ?? decoded.value.input_schema
    }))

    if (Option.isSome(tool)) tools.push(tool.value)
  }

  return { tools, toolsCaptured: tools.length > 0 }
}

const parseTools = (
  attrs: Schema.JsonObject,
  decoded: OpenLLMetryAttrs,
  fallbackTools: ReadonlyArray<Tool.Tool>,
  fallbackCaptured: boolean
): ParsedTools => {
  const indexed = parseIndexedTools(attrs)

  if (indexed.toolsCaptured) return indexed

  const definitions = decoded["gen_ai.tool.definitions"]

  if (definitions !== undefined) {
    return { tools: Normalize.normalizeTools(definitions), toolsCaptured: true }
  }

  return { tools: fallbackTools, toolsCaptured: fallbackCaptured }
}

const parseUsage = (decoded: OpenLLMetryAttrs): Option.Option<Usage.Usage> => {
  const lsMeta = decoded["langsmith.metadata.usage_metadata"]

  const compMeta = Option.getOrUndefined(
    Option.flatMap(
      Option.filter(Option.fromUndefinedOr(decoded["gen_ai.completion"]), Wire.isJsonObject),
      (obj) =>
        Option.flatMap(
          decodeCompletionUsageContainer(obj),
          (container) => Option.fromUndefinedOr(container.usage_metadata)
        )
    )
  )

  return Normalize.buildUsage({
    promptTokens: Option.fromUndefinedOr(
      decoded["gen_ai.usage.input_tokens"] ??
        decoded["gen_ai.usage.prompt_tokens"] ??
        lsMeta?.input_tokens ??
        compMeta?.input_tokens
    ),
    completionTokens: Option.fromUndefinedOr(
      decoded["gen_ai.usage.output_tokens"] ??
        decoded["gen_ai.usage.completion_tokens"] ??
        lsMeta?.output_tokens ??
        compMeta?.output_tokens
    ),
    cachedInputTokens: Option.fromUndefinedOr(
      decoded["gen_ai.usage.cache_read.input_tokens"] ??
        decoded["gen_ai.usage.cache_read_input_tokens"] ??
        lsMeta?.input_token_details?.cache_read ??
        compMeta?.input_token_details?.cache_read
    ),
    reasoningTokens: Option.fromUndefinedOr(
      decoded["gen_ai.usage.reasoning.output_tokens"] ??
        decoded["gen_ai.usage.reasoning_tokens"] ??
        lsMeta?.output_token_details?.reasoning ??
        compMeta?.output_token_details?.reasoning
    ),
    cost: Option.fromUndefinedOr(decoded["gen_ai.usage.cost_usd"] ?? decoded["gen_ai.usage.cost"]),
    inputIncludesCacheRead: true,
    outputExcludesReasoning: false
  })
}

const parseSampling = (decoded: OpenLLMetryAttrs): Option.Option<Sampling.Sampling> => {
  const promptInput = Option.getOrElse(
    Option.flatMap(
      Option.filter(Option.fromUndefinedOr(decoded["gen_ai.prompt"]), Wire.isJsonObject),
      decodeSamplingInput
    ),
    (): Normalize.SamplingInput => ({})
  )

  const rawStop = Option.orElse(
    Option.filter(Option.fromUndefinedOr(decoded["gen_ai.request.stop_sequences"]), (arr) => arr.length > 0),
    () =>
      Option.orElse(
        Option.filter(Option.fromUndefinedOr(decoded["llm.request.stop_sequences"]), (arr) => arr.length > 0),
        () => Option.filter(Option.fromUndefinedOr(decoded["langsmith.metadata.ls_stop"]), (arr) => arr.length > 0)
      )
  )

  const explicit = Wire.compact<Normalize.SamplingInput>({
    temperature: decoded["gen_ai.request.temperature"] ??
      decoded["llm.request.temperature"] ??
      decoded["langsmith.metadata.ls_temperature"],
    top_p: decoded["gen_ai.request.top_p"] ??
      decoded["llm.request.top_p"] ??
      decoded["langsmith.metadata.ls_top_p"],
    top_k: decoded["gen_ai.request.top_k"] ?? decoded["llm.request.top_k"],
    max_tokens: decoded["gen_ai.request.max_tokens"] ??
      decoded["llm.request.max_tokens"] ??
      decoded["langsmith.metadata.ls_max_tokens"],
    stop: Option.getOrUndefined(rawStop),
    seed: decoded["gen_ai.request.seed"] ?? decoded["llm.request.seed"],
    presence_penalty: decoded["gen_ai.request.presence_penalty"] ?? decoded["llm.request.presence_penalty"],
    frequency_penalty: decoded["gen_ai.request.frequency_penalty"] ?? decoded["llm.request.frequency_penalty"]
  })

  return Normalize.samplingFromInput({ ...promptInput, ...explicit })
}

const extract = (
  span: Otlp.Span,
  attrs: Schema.JsonObject,
  context: TraceContext
): Option.Option<Result.Result<ExtractedCall, DropReason>> => {
  const decodedOpt = decodeOpenLLMetryAttrs(attrs)

  if (Option.isNone(decodedOpt)) return Option.none()

  const decoded = decodedOpt.value

  if (!isOpenLLMetrySpan(span, attrs, decoded)) return Option.none()

  const parsedResult = parseMessagesAndReply(span, attrs, decoded)

  if (Result.isFailure(parsedResult)) return Option.some(Result.fail(parsedResult.failure))

  const {
    messages,
    reply,
    finishReason: parsedFinishReason,
    tools: promptTools,
    toolsCaptured: promptToolsCaptured
  } = parsedResult.success

  if (messages.length === 0 && Option.isNone(reply)) return Option.some(Result.fail("missing_content"))

  const { tools, toolsCaptured } = parseTools(attrs, decoded, promptTools, promptToolsCaptured)

  const model = Option.fromUndefinedOr(
    decoded["gen_ai.response.model"] ?? decoded["gen_ai.request.model"] ?? decoded["langsmith.metadata.ls_model_name"]
  )

  const sampling = parseSampling(decoded)
  const usage = parseUsage(decoded)
  const error = Normalize.spanError(span, attrs)

  const time = Normalize.timeSpanFromNanos(
    Option.fromUndefinedOr(span.startTimeUnixNano),
    Option.fromUndefinedOr(span.endTimeUnixNano)
  )

  const rawFinishReason = Option.orElse(
    parsedFinishReason,
    () => Normalize.firstNonEmptyString(Option.fromUndefinedOr(decoded["gen_ai.response.finish_reasons"]))
  )

  const finishReason = Normalize.normalizeFinishReason(rawFinishReason, reply, Option.isSome(error))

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
    firstTokenMs: Option.none(),
    at: Normalize.spanAt(span),
    session: context.session,
    endUser: context.endUser,
    labels: context.labels
  })))
}

const classifyUnmatched = (attrs: Schema.JsonObject): Option.Option<UnmatchedSpan> =>
  Option.flatMap(decodeClassifyAttrs(attrs), (decoded) => {
    if (isNonLlmKind(decoded)) return Option.some<UnmatchedSpan>("not_llm_span")

    if (isExplicitLlmKind(decoded)) return Option.some<UnmatchedSpan>("missing_content")

    if (
      decoded["langsmith.metadata.ls_model_name"] !== undefined ||
      decoded["llm.system"] !== undefined ||
      decoded["gen_ai.system"] !== undefined
    ) {
      return Option.some<UnmatchedSpan>("fallback_missing_content")
    }

    return Option.none()
  })

const extractContext = (attrs: Schema.JsonObject): SpanContextContribution =>
  Option.match(decodeOpenLLMetryContextAttrs(attrs), {
    onNone: () => emptyContextContribution,
    onSome: (decoded): SpanContextContribution => ({
      session: Option.map(
        Option.fromUndefinedOr(
          decoded["traceloop.association.properties.session_id"] ??
            decoded["langsmith.metadata.session_id"] ??
            decoded["langsmith.trace.session_id"]
        ),
        (id): Session => ({ id, via: "session_id" })
      ),
      endUser: Option.fromUndefinedOr(
        decoded["traceloop.association.properties.user_id"] ??
          decoded["langsmith.metadata.user_id"]
      ),
      labels: []
    })
  })

export const adapter: SpanAdapter = { extract, classifyUnmatched, extractContext }

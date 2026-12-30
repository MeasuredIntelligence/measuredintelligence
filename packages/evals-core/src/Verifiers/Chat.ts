/**
 * Port of verifiers' Chat Completions dialect (`verifiers/v1/dialects/chat.py`):
 *
 * - {@link parseMessage}, {@link parseTools}, and {@link parseRequest} are `parse_message`,
 *   `parse_tools` (`chat.py:134-205`), and `ChatDialect.parse_request` (`chat.py:512-527`).
 *   {@link parseSampling} is `ChatDialect.parse_sampling` (`chat.py:529-535`).
 * - {@link messageToWire} is `message_to_wire` (`chat.py:215-251`).
 * - {@link responseFromWire} is `response_from_wire` (`chat.py:254-272`).
 * - {@link emptyParser}, {@link feed}, and {@link finish} are `ChatStreamParser` (`chat.py:275-396`), whose
 *   reply is built as `parse_message` builds an assistant message (`chat.py:147-173`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { Match, Option, Predicate, Schema } from "effect"
import * as ChatCompletions from "../Inference/ChatCompletions.ts"
import {
  type Assistant,
  type Content,
  type ContentPart,
  type Message,
  Role,
  type Tool as ToolMessage,
  type ToolCall
} from "../internal/verifiersMessage.ts"
import { Name as ToolName, Tool } from "../internal/verifiersTool.ts"
import type * as Time from "../Time.ts"
import * as Wire from "../Wire.ts"
import * as Response from "./Response.ts"
import { Sampling } from "./Sampling.ts"
import * as Usage from "./Usage.ts"

const truthy = (value: Schema.Json): boolean => {
  if (Array.isArray(value)) return value.length > 0

  return Wire.isJsonObject(value) ? Object.keys(value).length > 0 : Boolean(value)
}

const isFinishReason = Schema.is(Response.FinishReason)

const CLIENT_TOOL_TYPES: ReadonlySet<string> = new Set(["function", "custom"])

const REASONING_FIELDS = ["reasoning", "reasoning_content", "reasoning_details"] as const

interface Text {
  readonly content?: string | undefined
  readonly reasoning?: string | undefined
  readonly refusal?: string | undefined
}

const DETAIL_CONTENT_FIELDS = new Map([["reasoning.summary", "summary"], ["reasoning.text", "text"]])

const DETAIL_KEYS = ["id", "index", "format"] as const

const textOf = (value: Schema.Json): string => Predicate.isString(value) ? value : ""

const reasoningText = (data: Schema.JsonObject): Option.Option<string> => {
  for (const field of REASONING_FIELDS) {
    const value = data[field]

    if (Predicate.isString(value) && value !== "") return Option.some(value)
  }

  const details = data["reasoning_details"]

  if (!Array.isArray(details)) return Option.none()

  const parts = details.flatMap((detail) => {
    if (!Wire.isJsonObject(detail)) return []
    const value = truthy(detail["text"]) ? detail["text"] : detail["summary"]

    return Predicate.isString(value) && value !== "" ? [value] : []
  })

  return parts.length === 0 ? Option.none() : Option.some(parts.join("\n"))
}

const toolCallOf = (call: Schema.Json): Option.Option<ToolCall> => {
  if (!Wire.isJsonObject(call)) return Option.none()
  const kind = truthy(call["type"]) ? call["type"] : call["custom"] != null ? "custom" : "function"

  if (kind !== "function" && kind !== "custom") return Option.none()
  const native = call[kind]

  if (!Wire.isJsonObject(native)) return Option.none()
  const id = call["id"]
  const name = native["name"]
  const args = native[kind === "custom" ? "input" : "arguments"]
  const namespace = native["namespace"]

  if (!Predicate.isString(id) || !Predicate.isString(name) || !Predicate.isString(args)) return Option.none()

  return Option.some(Wire.compact<ToolCall>({
    id,
    type: kind,
    name: ToolName.make(name),
    arguments: args,
    namespace: Predicate.isString(namespace) ? namespace : undefined
  }))
}

export const parseAssistant = (raw: Schema.JsonObject): Assistant => {
  const content = raw["content"]

  const text = Array.isArray(content)
    ? content.map((part) => Wire.isJsonObject(part) ? textOf(part["text"]) : "").join("")
    : textOf(content)

  const toolCalls = Array.isArray(raw["tool_calls"])
    ? raw["tool_calls"].flatMap((call) => Option.toArray(toolCallOf(call)))
    : []

  const details = raw["reasoning_details"]
  const providerState = Array.isArray(details) ? details.filter(Wire.isJsonObject) : []

  return Wire.compact<Assistant>({
    role: "assistant",
    content: text === "" ? undefined : text,
    reasoning_content: Option.getOrUndefined(reasoningText(raw)),
    tool_calls: toolCalls.length === 0 ? undefined : toolCalls,
    provider_state: providerState.length === 0 ? undefined : providerState
  })
}

const isRole = Schema.is(Role)

const contentToParts = (content: ChatCompletions.Content | null): Content => {
  if (content === null || Predicate.isString(content)) return content || ""

  return content.flatMap((part): ReadonlyArray<ContentPart> => {
    if (part.type === "text") return [{ type: "text", text: textOf(part["text"]) }]

    if (part.type !== "image_url") return []
    const image = part["image_url"]

    return [{ type: "image_url", image_url: { url: Wire.isJsonObject(image) ? textOf(image["url"]) : "" } }]
  })
}

export const parseMessage = (raw: ChatCompletions.Message): Message =>
  Match.value(isRole(raw.role) ? raw.role : "user").pipe(
    Match.when("system", (): Message => ({ role: "system", content: contentToParts(raw.content ?? null) })),
    Match.when("user", (): Message => ({ role: "user", content: contentToParts(raw.content ?? null) })),
    Match.when("assistant", () => parseAssistant(raw)),
    Match.when("tool", () => {
      const name = raw["name"]

      return Wire.compact<ToolMessage>({
        role: "tool",
        tool_call_id: raw.tool_call_id ?? "",
        content: contentToParts(raw.content ?? null),
        name: Predicate.isString(name) ? ToolName.make(name) : undefined
      })
    }),
    Match.exhaustive
  )

const MCP_SECRET_KEYS: ReadonlySet<string> = new Set(["authorization", "headers"])

const decodeTool = Schema.decodeUnknownOption(Tool)

const parseTools = (
  raw: ReadonlyArray<ChatCompletions.Tool>
): Option.Option<ReadonlyArray<Tool>> => {
  const tools: Array<Tool> = []

  for (const declaration of raw) {
    const kind = declaration.type
    const native = declaration[kind]
    const fields: Schema.JsonObject = Wire.isJsonObject(native) ? native : declaration

    const kept = kind === "mcp"
      ? Object.fromEntries(Object.entries(fields).filter(([key]) => !MCP_SECRET_KEYS.has(key.toLowerCase())))
      : fields

    const name = [kept["name"], kept["server_label"]].find((value) => truthy(value)) ?? kind
    const tool = decodeTool({ description: "", parameters: {}, ...kept, type: kind, name })

    if (Option.isNone(tool)) return Option.none()
    tools.push(tool.value)
  }

  return Option.some(tools)
}

export const parseRequest = (request: ChatCompletions.Request): Option.Option<{
  readonly messages: ReadonlyArray<Message>
  readonly tools: ReadonlyArray<Tool>
}> =>
  Option.map(parseTools(request.tools ?? []), (tools) => {
    const toolNames = new Map<string, ToolName>()

    const messages = request.messages.map((raw) => {
      const parsed = parseMessage(raw)
      const name = parsed.role === "tool" && parsed.name == null ? toolNames.get(parsed.tool_call_id) : undefined
      const message: Message = parsed.role === "tool" && name !== undefined ? { ...parsed, name } : parsed

      if (message.role === "assistant") {
        for (const call of message.tool_calls ?? []) toolNames.set(call.id, call.name)
      }

      return message
    })

    return { messages, tools }
  })

const contentToWire = (content: Content): ChatCompletions.Content =>
  Predicate.isString(content) ? ChatCompletions.Text.make(content) : content.map((part) => ({ ...part }))

const toolCallToWire = (call: ToolCall): ChatCompletions.ToolCall => {
  const type = call.type ?? "function"

  const native = Wire.compact<Schema.JsonObject>({
    name: call.name,
    namespace: call.namespace || undefined,
    [type === "custom" ? "input" : "arguments"]: call.arguments
  })

  return { id: ChatCompletions.ToolCallId.make(call.id), type, [type]: native }
}

export const messageToWire = (message: Message): ChatCompletions.Message => {
  if (message.role === "tool") {
    return Wire.compact<ChatCompletions.Message>({
      role: "tool",
      tool_call_id: ChatCompletions.ToolCallId.make(message.tool_call_id),
      content: contentToWire(message.content),
      name: message.name || undefined
    })
  }

  if (message.role !== "assistant") return { role: message.role, content: contentToWire(message.content) }

  const toolCalls = message.tool_calls ?? []

  const providerState = message.provider_state ?? []

  return Wire.compact<ChatCompletions.Message>({
    role: "assistant",
    content: message.content == null && toolCalls.length > 0 ? null : ChatCompletions.Text.make(message.content ?? ""),
    reasoning_details: providerState.length === 0 ? undefined : providerState,
    reasoning_content: providerState.length === 0 ? message.reasoning_content ?? undefined : undefined,
    tool_calls: toolCalls.length === 0 ? undefined : toolCalls.map(toolCallToWire)
  })
}

export const toolToWire = (tool: Tool): ChatCompletions.Tool => {
  const { type = "function", ...fields } = tool

  return { type, [type]: fields }
}

const SAMPLING_FIELDS: ReadonlySet<string> = new Set([
  "temperature",
  "top_p",
  "top_k",
  "min_p",
  "max_tokens",
  "max_completion_tokens",
  "reasoning_effort",
  "seed",
  "stop",
  "n",
  "logprobs",
  "top_logprobs",
  "logit_bias",
  "frequency_penalty",
  "presence_penalty",
  "repetition_penalty",
  "response_format",
  "service_tier",
  "tool_choice",
  "parallel_tool_calls",
  "extra_body"
])

const decodeSampling = Schema.decodeUnknownOption(Sampling)

export const parseSampling = (request: ChatCompletions.Request): Option.Option<Sampling> => {
  const { max_completion_tokens: maxCompletionTokens, ...settings } = Object.fromEntries(
    Object.entries(request).filter(([key]) => SAMPLING_FIELDS.has(key))
  )

  const aliased = maxCompletionTokens != null && !("max_tokens" in settings)
    ? { ...settings, max_tokens: maxCompletionTokens }
    : settings

  return decodeSampling(Object.fromEntries(Object.entries(aliased).filter(([, value]) => value !== null)))
}

interface Fields {
  readonly id: string
  readonly created: number
  readonly model: string
  readonly message: Schema.JsonObject
  readonly finishReason: string | null
  readonly usage: ChatCompletions.Usage | null | undefined
}

const responseOf = (fields: Fields): Response.Response =>
  Wire.compact<Response.Response>({
    id: fields.id,
    created: fields.created,
    model: fields.model,
    message: parseAssistant(fields.message),
    finish_reason: isFinishReason(fields.finishReason) ? fields.finishReason : null,
    usage: fields.usage == null ? undefined : Usage.fromOpenai(fields.usage)
  })

const createdOf = (value: Schema.Json, fallback: number): number =>
  Predicate.isNumber(value) && Number.isInteger(value) ? value : fallback

export const responseFromWire = (completion: ChatCompletions.Completion): Option.Option<Response.Response> => {
  const choice = completion.choices[0]

  if (choice === undefined) return Option.none()

  return Option.some(responseOf({
    id: completion.id,
    created: createdOf(completion["created"] ?? null, 0),
    model: completion.model,
    message: choice.message,
    finishReason: choice.finish_reason,
    usage: completion.usage
  }))
}

interface Native {
  readonly name: string
  readonly namespace?: string | undefined
}

interface ToolCallSlot {
  readonly id: string
  readonly type?: string
  readonly natives: ReadonlyMap<string, Native>
  readonly input: string
}

export interface StreamParser {
  readonly head?: ChatCompletions.Chunk | undefined
  readonly systemFingerprint?: ChatCompletions.Chunk["system_fingerprint"]
  readonly serviceTier?: ChatCompletions.Chunk["service_tier"]
  readonly usage?: ChatCompletions.Usage | undefined
  readonly finishReason?: string | undefined
  readonly text: Text
  readonly reasoningDetails: ReadonlyArray<Schema.JsonObject>
  readonly toolCalls: ReadonlyMap<number, ToolCallSlot>
  readonly logprobs?: Schema.Json | undefined
}

export const emptyParser: StreamParser = { text: {}, reasoningDetails: [], toolCalls: new Map() }

const sameDetailKey = (previous: Schema.JsonObject, detail: Schema.JsonObject): boolean =>
  ["id", "index", "format"].every((field) =>
    previous[field] == null || detail[field] == null || previous[field] === detail[field]
  )

const mergedSignature = (previous: Schema.Json, incoming: Schema.Json): Option.Option<Schema.Json> => {
  if (Predicate.isString(previous) && Predicate.isString(incoming)) return Option.some(previous + incoming)

  if (truthy(previous)) return Option.some(previous)

  return incoming == null ? Option.none() : Option.some(incoming)
}

const addDetail = (
  details: ReadonlyArray<Schema.JsonObject>,
  detail: Schema.JsonObject
): ReadonlyArray<Schema.JsonObject> => {
  const previous: Schema.JsonObject = details.at(-1) ?? {}
  const type = detail["type"]
  const contentField = Predicate.isString(type) ? DETAIL_CONTENT_FIELDS.get(type) : undefined

  if (contentField === undefined || type !== previous["type"] || !sameDetailKey(previous, detail)) {
    return [...details, detail]
  }

  const keys = DETAIL_KEYS.flatMap((field) => {
    const value = truthy(previous[field]) ? previous[field] : detail[field]

    return value == null ? [] : [[field, value] as const]
  })

  const signature = Option.toArray(
    Option.map(
      mergedSignature(previous["signature"] ?? null, detail["signature"] ?? null),
      (value) => ["signature", value] as const
    )
  )

  return [
    ...details.slice(0, -1),
    {
      ...previous,
      [contentField]: textOf(previous[contentField]) + textOf(detail[contentField]),
      ...Object.fromEntries([...keys, ...signature])
    }
  ]
}

const nativeOf = (native: Native, delta: Schema.JsonObject): Native => {
  const name = delta["name"]
  const namespace = delta["namespace"]

  return {
    name: Predicate.isString(name) && name !== "" ? name : native.name,
    namespace: Predicate.isString(namespace) && namespace !== "" ? namespace : native.namespace
  }
}

const addToolCall = (
  calls: ReadonlyMap<number, ToolCallSlot>,
  delta: ChatCompletions.ToolCallDelta
): ReadonlyMap<number, ToolCallSlot> => {
  const index = delta.index
  const existing = calls.get(index)
  const slot: ToolCallSlot = { natives: new Map(), input: "", ...existing, id: delta.id || existing?.id || "" }

  const kind = (delta.type || undefined) ??
    (delta["custom"] != null ? "custom" : delta.function != null ? "function" : slot.type)

  const next = new Map(calls)

  if (kind === undefined) return next.set(index, slot)
  const deltaNative = delta[kind]
  const streamed: Schema.JsonObject = Wire.isJsonObject(deltaNative) ? deltaNative : {}
  const piece = streamed[kind === "custom" ? "input" : "arguments"]

  return next.set(index, {
    ...slot,
    type: kind,
    natives: new Map(slot.natives).set(kind, nativeOf(slot.natives.get(kind) ?? { name: "" }, streamed)),
    input: slot.input + textOf(piece)
  })
}

const appended = (text: Option.Option<string>, piece: Schema.Json): Option.Option<string> =>
  Predicate.isString(piece) ? Option.some(Option.getOrElse(text, () => "") + piece) : text

const addText = (text: Text, delta: ChatCompletions.Delta): Text => ({
  content: Option.getOrUndefined(appended(Option.fromUndefinedOr(text.content), delta.content ?? null)),
  reasoning: Option.getOrUndefined(appended(Option.fromUndefinedOr(text.reasoning), delta.reasoning ?? null)),
  refusal: Option.getOrUndefined(appended(Option.fromUndefinedOr(text.refusal), delta.refusal ?? null))
})

const mergedLogprobs = (previous: Option.Option<Schema.Json>, incoming: Schema.Json): Option.Option<Schema.Json> => {
  if (incoming == null) return previous

  return Option.match(previous, {
    onNone: () => Option.some(incoming),
    onSome: (held) => {
      if (!Wire.isJsonObject(held) || !Wire.isJsonObject(incoming)) return Option.some(incoming)

      const arrays = (["content", "refusal"] as const).flatMap((field) => {
        const before = held[field]
        const added = incoming[field]

        if (Array.isArray(before) && Array.isArray(added)) return [[field, [...before, ...added]] as const]

        if (Array.isArray(before) && added == null) return [[field, before] as const]

        return []
      })

      return Option.some({ ...held, ...incoming, ...Object.fromEntries(arrays) })
    }
  })
}

const addChoice = (parser: StreamParser, choice: ChatCompletions.ChunkChoice): StreamParser => {
  const delta = choice.delta
  const details = delta["reasoning_details"]

  return {
    ...parser,
    text: addText(parser.text, delta),
    reasoningDetails: Array.isArray(details)
      ? details.filter(Wire.isJsonObject).reduce(addDetail, parser.reasoningDetails)
      : parser.reasoningDetails,
    toolCalls: (delta.tool_calls ?? []).reduce(addToolCall, parser.toolCalls),
    logprobs: Option.getOrUndefined(mergedLogprobs(Option.fromUndefinedOr(parser.logprobs), choice.logprobs ?? null)),
    finishReason: choice.finish_reason || parser.finishReason
  }
}

export const feed = (parser: StreamParser, chunk: ChatCompletions.Chunk): StreamParser => {
  const next: StreamParser = {
    ...parser,
    head: parser.head ?? chunk,
    systemFingerprint: chunk.system_fingerprint ?? parser.systemFingerprint,
    serviceTier: chunk.service_tier ?? parser.serviceTier,
    usage: chunk.usage ?? parser.usage
  }

  return chunk.choices.filter((choice) => choice.index === 0).reduce(addChoice, next)
}

const toolCallWire = (slot: ToolCallSlot, defaultArgs: boolean): Option.Option<Schema.JsonObject> => {
  if (slot.type === undefined || !CLIENT_TOOL_TYPES.has(slot.type)) return Option.none()
  const native = slot.natives.get(slot.type) ?? { name: "" }

  return Option.some({
    id: slot.id,
    type: slot.type,
    [slot.type]: Wire.compact<Schema.JsonObject>({
      name: native.name,
      namespace: native.namespace,
      [slot.type === "custom" ? "input" : "arguments"]: defaultArgs && slot.type === "function" && slot.input === ""
        ? "{}"
        : slot.input
    })
  })
}

const decodeCompletion = Schema.decodeUnknownOption(ChatCompletions.Completion)

export const finishCompletion = (parser: StreamParser): Option.Option<ChatCompletions.Completion> => {
  if (parser.head === undefined) return Option.none()

  const toolCalls = [...parser.toolCalls.entries()]
    .toSorted(([a], [b]) => a - b)
    .flatMap(([, slot]) => Option.toArray(toolCallWire(slot, true)))

  const content = parser.text.content === undefined || (parser.text.content === "" && toolCalls.length > 0)
    ? (toolCalls.length > 0 ? null : "")
    : parser.text.content

  return decodeCompletion(Wire.compact<Schema.JsonObject>({
    id: parser.head.id,
    object: "chat.completion",
    created: parser.head.created,
    model: parser.head.model,
    system_fingerprint: parser.systemFingerprint,
    service_tier: parser.serviceTier,
    choices: [Wire.compact<Schema.JsonObject>({
      index: 0,
      message: Wire.compact<Schema.JsonObject>({
        role: "assistant",
        content,
        refusal: parser.text.refusal || undefined,
        reasoning: parser.text.reasoning || undefined,
        tool_calls: toolCalls.length === 0 ? undefined : toolCalls,
        reasoning_details: parser.reasoningDetails.length === 0 ? undefined : parser.reasoningDetails
      }),
      finish_reason: parser.finishReason ?? null,
      logprobs: parser.logprobs
    })],
    usage: parser.usage
  }))
}

export const finish = (parser: StreamParser, at: Time.EpochMillis): Response.Response => {
  const toolCalls = [...parser.toolCalls.entries()]
    .toSorted(([a], [b]) => a - b)
    .flatMap(([, slot]) => Option.toArray(toolCallWire(slot, false)))

  const message = Wire.compact<Schema.JsonObject>({
    role: "assistant",
    content: parser.text.content ?? null,
    reasoning: parser.text.reasoning,
    tool_calls: toolCalls.length === 0 ? undefined : toolCalls,
    reasoning_details: parser.reasoningDetails.length === 0 ? undefined : parser.reasoningDetails
  })

  return responseOf({
    id: parser.head?.id ?? "vf-intercept",
    created: createdOf(parser.head?.["created"] ?? null, Math.floor(at / 1000)),
    model: parser.head?.model ?? "",
    message,
    finishReason: parser.finishReason ?? "stop",
    usage: parser.usage
  })
}

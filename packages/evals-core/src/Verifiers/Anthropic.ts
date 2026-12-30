/**
 * Port of verifiers' Anthropic Messages dialect (`verifiers/v1/dialects/anthropic.py`):
 *
 * - {@link parseRequest} is `AnthropicDialect.parse_request` (`anthropic.py:523-542`), over `parse_messages`
 *   (`anthropic.py:225-284`) and `parse_content` (`anthropic.py:108-129`).
 * - {@link parseSampling} is `AnthropicDialect.parse_sampling` (`anthropic.py:643-655`).
 * - {@link responseFromWire} is `response_from_wire` (`anthropic.py:287-341`).
 * - {@link emptyParser}, {@link feed} and {@link finish} are `AnthropicStreamParser` (`anthropic.py:344-406`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { Match, Option, Predicate, Schema } from "effect"
import * as Messages from "../Inference/Messages.ts"
import * as PythonJson from "../internal/pythonJson.ts"
import type { Assistant, Content, ContentPart, Message, ToolCall } from "../internal/verifiersMessage.ts"
import { Name as ToolName, Tool } from "../internal/verifiersTool.ts"
import * as Wire from "../Wire.ts"
import type * as Response from "./Response.ts"
import { Sampling } from "./Sampling.ts"
import * as Usage from "./Usage.ts"

const textOf = (value: Schema.Json): string => Predicate.isString(value) ? value : ""

const STOP_REASONS: ReadonlyMap<string, Response.FinishReason> = new Map([
  ["end_turn", "stop"],
  ["max_tokens", "length"],
  ["tool_use", "tool_calls"],
  ["stop_sequence", "stop"]
])

const THINKING_ORDER: ReadonlyMap<string, number> = new Map([["redacted_thinking", 0], ["thinking", 1]])

const rankOf = (block: Schema.JsonObject): number => THINKING_ORDER.get(textOf(block["type"])) ?? 2

const byThinkingOrder = (blocks: ReadonlyArray<Schema.JsonObject>): ReadonlyArray<Schema.JsonObject> =>
  blocks.toSorted((a, b) => rankOf(a) - rankOf(b))

export const parseContent = (content: Schema.Json): Content => {
  if (Predicate.isString(content)) return content
  const blocks = Array.isArray(content) ? content.filter(Wire.isJsonObject) : []
  const only = blocks.length === 1 && Array.isArray(content) && content.length === 1 ? blocks[0] : undefined

  if (only !== undefined && only["type"] === "text") return textOf(only["text"])

  return blocks.flatMap((block): ReadonlyArray<ContentPart> => {
    if (block["type"] === "text") return [{ type: "text", text: textOf(block["text"]) }]

    if (block["type"] !== "image") return []
    const source = Wire.isJsonObject(block["source"]) ? block["source"] : {}

    const url = source["type"] === "url"
      ? textOf(source["url"])
      : `data:${textOf(source["media_type"])};base64,${textOf(source["data"])}`

    return [{ type: "image_url", image_url: { url } }]
  })
}

const toolCallOf = (block: Schema.JsonObject): ToolCall => {
  const input = block["input"]
  const namespace = block["toolset_name"]

  return Wire.compact<ToolCall>({
    id: textOf(block["id"]),
    type: "function",
    name: ToolName.make(textOf(block["name"])),
    namespace: Predicate.isString(namespace) ? namespace : undefined,
    arguments: PythonJson.dumpsInOrder(PythonJson.fromJson(PythonJson.truthy(input) ? input! : {}))
  })
}

export const assistantOf = (blocks: ReadonlyArray<Schema.JsonObject>): Assistant => {
  const text = blocks.flatMap((block) => block["type"] === "text" ? [textOf(block["text"])] : []).join("")
  const reasoning = blocks.flatMap((block) => block["type"] === "thinking" ? [textOf(block["thinking"])] : []).join("")
  const calls = blocks.flatMap((block) => block["type"] === "tool_use" ? [toolCallOf(block)] : [])
  const state = byThinkingOrder(blocks.filter((block) => block["type"] !== "text" && block["type"] !== "tool_use"))

  return Wire.compact<Assistant>({
    role: "assistant",
    content: text === "" ? undefined : text,
    reasoning_content: reasoning === "" ? undefined : reasoning,
    tool_calls: calls.length === 0 ? undefined : calls,
    provider_state: state.length === 0 ? undefined : state
  })
}

const parseMessages = (request: Messages.Request): ReadonlyArray<Message> => {
  const system: ReadonlyArray<Message> = PythonJson.truthy(request.system ?? null)
    ? [{ role: "system", content: parseContent(request.system ?? null) }]
    : []

  return [
    ...system,
    ...request.messages.flatMap(({ role, content }): ReadonlyArray<Message> => {
      if (role === "assistant") {
        return [assistantOf(Predicate.isString(content) ? [{ type: "text", text: content }] : content)]
      }

      if (Predicate.isString(content)) return [{ role: "user", content }]
      const results = content.filter((block) => block.type === "tool_result")
      const rest = content.filter((block) => block.type !== "tool_result")

      return [
        ...results.map((block): Message => ({
          role: "tool",
          tool_call_id: textOf(block["tool_use_id"]),
          content: parseContent(block["content"])
        })),
        ...(rest.length === 0 ? [] : [{ role: "user" as const, content: parseContent(rest) }])
      ]
    })
  ]
}

const decodeTool = Schema.decodeUnknownOption(Tool)

const parseTools = (tools: ReadonlyArray<Messages.Tool>): Option.Option<ReadonlyArray<Tool>> =>
  Option.all(tools.map(({ input_schema: inputSchema, ...tool }) => {
    const name = [tool.name, tool["mcp_server_name"], tool.type].find((value) => PythonJson.truthy(value ?? null))

    return decodeTool({
      description: "",
      ...tool,
      name,
      type: tool.type === undefined || tool.type === "custom" ? "function" : tool.type,
      parameters: inputSchema ?? {}
    })
  }))

export const parseRequest = (request: Messages.Request): Option.Option<{
  readonly messages: ReadonlyArray<Message>
  readonly tools: ReadonlyArray<Tool>
}> => Option.map(parseTools(request.tools ?? []), (tools) => ({ messages: parseMessages(request), tools }))

const SAMPLING_FIELDS: ReadonlySet<string> = new Set([
  "temperature",
  "top_p",
  "top_k",
  "max_tokens",
  "service_tier",
  "stop_sequences",
  "thinking",
  "tool_choice",
  "output_config"
])

const decodeSampling = Schema.decodeUnknownOption(Sampling)

export const parseSampling = (request: Messages.Request): Option.Option<Sampling> => {
  const { output_config: outputConfig, ...settings } = Object.fromEntries(
    Object.entries(request).filter(([key, value]) => SAMPLING_FIELDS.has(key) && value !== null)
  )

  if (!Wire.isJsonObject(outputConfig)) {
    return decodeSampling(outputConfig === undefined ? settings : { ...settings, output_config: outputConfig })
  }

  const { effort, ...config } = outputConfig
  const lifted = PythonJson.truthy(effort)
  const rest = lifted ? config : outputConfig

  return decodeSampling(Wire.compact<Schema.JsonObject>({
    ...settings,
    reasoning_effort: lifted ? effort : undefined,
    output_config: Object.keys(rest).length === 0 ? undefined : rest
  }))
}

export const responseFromWire = (message: Messages.Message): Response.Response => ({
  id: message.id,
  created: 0,
  model: message.model,
  message: assistantOf(message.content),
  finish_reason: STOP_REASONS.get(message.stop_reason ?? "") ?? null,
  usage: Usage.fromAnthropic(message.usage)
})

export interface StreamParser {
  readonly message?: Messages.Message | undefined
  readonly blocks: ReadonlyMap<number, Schema.JsonObject>
  readonly inputs: ReadonlyMap<number, string>
}

export const emptyParser: StreamParser = { blocks: new Map(), inputs: new Map() }

const DELTA_FIELDS: ReadonlyMap<string, string> = new Map([
  ["text_delta", "text"],
  ["thinking_delta", "thinking"],
  ["signature_delta", "signature"]
])

const UNSTARTED = { type: "text", text: "" } satisfies Schema.JsonObject

const addDelta = (
  parser: StreamParser,
  index: number,
  delta: { readonly type: string; readonly [key: string]: Schema.Json }
): StreamParser => {
  if (delta.type === "input_json_delta") {
    return {
      ...parser,
      inputs: new Map(parser.inputs).set(index, (parser.inputs.get(index) ?? "") + textOf(delta["partial_json"]))
    }
  }

  if (delta.type === "citations_delta") {
    const citation = delta["citation"]

    if (citation === undefined) return parser
    const block: Schema.JsonObject = parser.blocks.get(index) ?? UNSTARTED
    const citations = Array.isArray(block["citations"]) ? block["citations"] : []

    return {
      ...parser,
      blocks: new Map(parser.blocks).set(index, { ...block, citations: [...citations, citation] })
    }
  }

  const field = DELTA_FIELDS.get(delta.type)

  if (field === undefined) return parser
  const block: Schema.JsonObject = parser.blocks.get(index) ?? UNSTARTED

  return {
    ...parser,
    blocks: new Map(parser.blocks).set(index, { ...block, [field]: textOf(block[field]) + textOf(delta[field]) })
  }
}

export const feed = (parser: StreamParser, event: Messages.StreamEvent): StreamParser =>
  Match.value(event).pipe(
    Match.discriminatorsExhaustive("type")({
      message_start: ({ message }): StreamParser => ({ ...parser, message }),
      content_block_start: ({ content_block, index }): StreamParser => ({
        ...parser,
        blocks: new Map(parser.blocks).set(index, content_block)
      }),
      content_block_delta: ({ delta, index }) => addDelta(parser, index, delta),
      content_block_stop: () => parser,
      message_delta: ({ context_management, delta, usage }): StreamParser =>
        parser.message === undefined ? parser : {
          ...parser,
          message: Wire.compact<Messages.Message>({
            ...parser.message,
            container: delta.container ?? parser.message.container,
            context_management: context_management ?? parser.message.context_management,
            stop_details: delta.stop_details ?? parser.message.stop_details,
            stop_reason: delta.stop_reason ?? parser.message.stop_reason,
            stop_sequence: delta.stop_sequence ?? parser.message.stop_sequence,
            usage: Messages.withDeltaUsage(parser.message.usage, usage)
          })
        },
      message_stop: () => parser
    })
  )

// oxlint-disable-next-line ambral/no-json-codec-alias -- `input_json_delta` arrives in fragments across stream events, so no event schema holds complete JSON and truncated non-JSON streams must fall back to the block's initial input
const parseJson = Schema.decodeOption(Schema.fromJsonString(Schema.Json))

const decodeMessage = Schema.decodeUnknownOption(Messages.Message)

export const finishMessage = (parser: StreamParser): Option.Option<Messages.Message> => {
  if (parser.message === undefined) return Option.none()

  const content = [...parser.blocks.entries()].toSorted(([a], [b]) => a - b).map(([index, block]) => {
    const input = parser.inputs.get(index)

    return input === undefined
      ? block
      : Option.match(parseJson(input === "" ? "{}" : input), {
        onNone: () => block,
        onSome: (parsed) => ({ ...block, input: parsed })
      })
  })

  return decodeMessage({ ...parser.message, content })
}

export const finish = (parser: StreamParser): Option.Option<Response.Response> =>
  Option.map(finishMessage(parser), responseFromWire)

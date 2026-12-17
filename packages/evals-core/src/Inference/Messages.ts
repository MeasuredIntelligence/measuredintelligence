import { Match, Record, type Result, Schema, Stream, Struct } from "effect"
import { ModelName } from "../Ids.ts"
import { Name as ToolName } from "../Verifiers/Tool.ts"
import * as Wire from "../Wire.ts"
import * as ChatCompletions from "./ChatCompletions.ts"
import type * as ClientRequest from "./ClientRequest.ts"
import * as Coverage from "./Coverage.ts"
import * as Tokens from "./Tokens.ts"
import * as WireJson from "./WireJson.ts"

export const Text = Schema.String.pipe(Schema.brand("MessagesText")).annotate({ identifier: "MessagesText" })

export type Text = typeof Text.Type

export const Version = Schema.String.pipe(Schema.brand("MessagesVersion")).annotate({ identifier: "MessagesVersion" })

export type Version = typeof Version.Type

export const Beta = Schema.String.pipe(Schema.brand("MessagesBeta")).annotate({ identifier: "MessagesBeta" })

export type Beta = typeof Beta.Type

export const Betas = Schema.String.pipe(Schema.brand("MessagesBetas")).annotate({ identifier: "MessagesBetas" })

export type Betas = typeof Betas.Type

export const BlockParam = Wire.loose({
  type: Schema.String
}).annotate({ identifier: "MessagesBlockParam" })

export type BlockParam = typeof BlockParam.Type

export const Content = Schema.Union([Text, Schema.Array(BlockParam)]).annotate({
  identifier: "MessagesContent"
})

export type Content = typeof Content.Type

export const Role = Schema.String.pipe(Schema.brand("MessagesRole")).annotate({ identifier: "MessagesRole" })

export type Role = typeof Role.Type

const MessageParam = Wire.loose({
  role: Role,
  content: Content
}).annotate({ identifier: "MessagesMessageParam" })

export const ToolDescription = Schema.String.pipe(Schema.brand("MessagesToolDescription")).annotate({
  identifier: "MessagesToolDescription"
})

export const Tool = Wire.loose({
  type: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(ToolName),
  description: Schema.optionalKey(ToolDescription),
  input_schema: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json))
}).annotate({ identifier: "MessagesTool" })

export type Tool = typeof Tool.Type

export const Request = Wire.loose({
  model: ModelName,
  max_tokens: Tokens.TokenCount,
  messages: Schema.Array(MessageParam),
  system: Schema.optionalKey(Content),
  tools: Schema.optionalKey(Schema.Array(Tool)),
  stream: Schema.optionalKey(Schema.Boolean),
  session_id: Schema.optionalKey(Schema.Json)
}).annotate({ identifier: "MessagesRequest" })

export type Request = typeof Request.Type

const RULES = {
  model: "covered",
  max_tokens: "covered",
  messages: "covered",
  cache_control: "covered",
  inference_geo: { coveredAt: ["global"] },
  metadata: "covered",
  output_config: "covered",
  service_tier: "covered",
  speed: { coveredAt: ["standard"] },
  stop_sequences: "covered",
  stream: "covered",
  system: "covered",
  temperature: "covered",
  thinking: "covered",
  tool_choice: "covered",
  tools: "covered",
  top_k: "covered",
  top_p: "covered"
} satisfies Coverage.Rules

export const standard: ReadonlyArray<string> = Record.keys(RULES)

// verifiers' _CLIENT_TOOL_TYPE:
// https://github.com/PrimeIntellect-ai/verifiers/blob/ebb526dfb715fadb2b91405535503e2d4bb6a6c3/verifiers/v1/dialects/anthropic.py#L60
const isClientTool = (type: string): boolean =>
  type === "custom" || /^(?:bash|text_editor|computer|memory)_\d{8}$/.test(type)

export const uncovered = (request: Request): ReadonlyArray<string> => [
  ...(request.tools ?? []).flatMap(({ type }) => type === undefined || isClientTool(type) ? [] : [type]),
  ...Coverage.uncoveredKeys(RULES, request)
]

export const DEFAULT_VERSION = Version.make("2023-06-01")

export const TextBlock = Schema.Struct({
  type: Schema.Literal("text"),
  text: Text,
  citations: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Json)))
}).annotate({ identifier: "MessagesTextBlock" })

export const Signature = Schema.String.pipe(Schema.brand("MessagesSignature")).annotate({
  identifier: "MessagesSignature"
})

export type Signature = typeof Signature.Type

export const Thinking = Schema.Struct({
  type: Schema.Literal("thinking"),
  thinking: Text,
  signature: Signature
}).annotate({ identifier: "MessagesThinkingBlock" })

const EncryptedThinking = Schema.String.pipe(Schema.brand("MessagesEncryptedThinking")).annotate({
  identifier: "MessagesEncryptedThinking"
})

export const RedactedThinking = Schema.Struct({
  type: Schema.Literal("redacted_thinking"),
  data: EncryptedThinking
}).annotate({ identifier: "MessagesRedactedThinkingBlock" })

export const ToolUseId = Schema.String.pipe(Schema.brand("MessagesToolUseId")).annotate({
  identifier: "MessagesToolUseId"
})

export type ToolUseId = typeof ToolUseId.Type

const ToolsetName = Schema.String.pipe(Schema.brand("MessagesToolsetName")).annotate({
  identifier: "MessagesToolsetName"
})

export const ToolUse = Schema.Struct({
  type: Schema.Literal("tool_use"),
  id: ToolUseId,
  caller: Schema.optionalKey(Schema.Json),
  name: ToolName,
  input: Schema.Json,
  toolset_name: Schema.optionalKey(Schema.NullOr(ToolsetName))
}).annotate({ identifier: "MessagesToolUseBlock" })

const OtherBlock = Wire.loose({
  type: Schema.String
}).annotate({ identifier: "MessagesOtherBlock" })

export const ContentBlock = Schema.Union([TextBlock, Thinking, RedactedThinking, ToolUse, OtherBlock]).annotate({
  identifier: "MessagesContentBlock"
})

export type ContentBlock = typeof ContentBlock.Type

const InferenceGeo = Schema.String.pipe(Schema.brand("MessagesInferenceGeo")).annotate({
  identifier: "MessagesInferenceGeo"
})

const ServiceTier = Schema.String.pipe(Schema.brand("MessagesServiceTier")).annotate({
  identifier: "MessagesServiceTier"
})

const Speed = Schema.String.pipe(Schema.brand("MessagesSpeed")).annotate({ identifier: "MessagesSpeed" })

export const Usage = Schema.Struct({
  input_tokens: Tokens.TokenCount,
  output_tokens: Tokens.TokenCount,
  output_tokens_details: Schema.optionalKey(Schema.NullOr(Schema.Struct({
    thinking_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount))
  }))),
  cache_creation_input_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount)),
  cache_read_input_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount)),
  cache_creation: Schema.optionalKey(Schema.NullOr(Schema.Struct({
    ephemeral_5m_input_tokens: Tokens.TokenCount,
    ephemeral_1h_input_tokens: Tokens.TokenCount
  }))),
  inference_geo: Schema.optionalKey(Schema.NullOr(InferenceGeo)),
  server_tool_use: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  service_tier: Schema.optionalKey(Schema.NullOr(ServiceTier)),
  speed: Schema.optionalKey(Schema.NullOr(Speed)),
  cost: Schema.optionalKey(Schema.NullOr(Tokens.ShownCostUsd)).annotate({
    description: "What the call costs, in USD."
  })
}).annotate({ identifier: "MessagesUsage" })

export type Usage = typeof Usage.Type

export const MessageId = Schema.String.pipe(Schema.brand("MessagesMessageId")).annotate({
  identifier: "MessagesMessageId"
})

export type MessageId = typeof MessageId.Type

export const StopReason = Schema.String.pipe(Schema.brand("MessagesStopReason")).annotate({
  identifier: "MessagesStopReason"
})

export type StopReason = typeof StopReason.Type

const StopSequence = Schema.String.pipe(Schema.brand("MessagesStopSequence")).annotate({
  identifier: "MessagesStopSequence"
})

export const Message = Schema.Struct({
  id: MessageId,
  type: Schema.Literal("message"),
  role: Schema.Literal("assistant"),
  container: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  content: Schema.Array(ContentBlock),
  model: ModelName,
  stop_reason: Schema.NullOr(StopReason),
  stop_details: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  stop_sequence: Schema.optionalKey(Schema.NullOr(StopSequence)),
  usage: Usage,
  context_management: Schema.optionalKey(Schema.NullOr(Schema.Json))
}).annotate({ identifier: "MessagesMessage" })

export type Message = typeof Message.Type

export const withDeltaUsage = (usage: Usage, delta: DeltaUsage): Usage =>
  Wire.compact<Usage>({
    ...usage,
    input_tokens: delta.input_tokens ?? usage.input_tokens,
    output_tokens: delta.output_tokens,
    output_tokens_details: delta.output_tokens_details ?? usage.output_tokens_details,
    cache_creation_input_tokens: delta.cache_creation_input_tokens ?? usage.cache_creation_input_tokens,
    cache_read_input_tokens: delta.cache_read_input_tokens ?? usage.cache_read_input_tokens,
    cache_creation: delta.cache_creation ?? usage.cache_creation,
    inference_geo: delta.inference_geo ?? usage.inference_geo,
    server_tool_use: delta.server_tool_use ?? usage.server_tool_use,
    service_tier: delta.service_tier ?? usage.service_tier,
    speed: delta.speed ?? usage.speed,
    cost: delta.cost ?? usage.cost
  })

const BlockIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(
  Schema.brand("MessagesBlockIndex")
).annotate({ identifier: "MessagesBlockIndex" })

export const PartialJson = Schema.String.pipe(Schema.brand("MessagesPartialJson")).annotate({
  identifier: "MessagesPartialJson"
})

export type PartialJson = typeof PartialJson.Type

const MessageStart = Schema.Struct({
  type: Schema.Literal("message_start"),
  message: Message
}).annotate({ identifier: "MessagesMessageStart" })

const ContentBlockStart = Schema.Struct({
  type: Schema.Literal("content_block_start"),
  index: BlockIndex,
  content_block: ContentBlock
}).annotate({ identifier: "MessagesContentBlockStart" })

export const TextDelta = Schema.Struct({
  type: Schema.Literal("text_delta"),
  text: Text
}).annotate({ identifier: "MessagesTextDelta" })

export const InputJsonDelta = Schema.Struct({
  type: Schema.Literal("input_json_delta"),
  partial_json: PartialJson
}).annotate({ identifier: "MessagesInputJsonDelta" })

export const ThinkingDelta = Schema.Struct({
  type: Schema.Literal("thinking_delta"),
  thinking: Text
}).annotate({ identifier: "MessagesThinkingDelta" })

export const SignatureDelta = Schema.Struct({
  type: Schema.Literal("signature_delta"),
  signature: Signature
}).annotate({ identifier: "MessagesSignatureDelta" })

const OtherDelta = Wire.loose({
  type: Schema.String
}).annotate({ identifier: "MessagesOtherDelta" })

export const BlockDelta = Schema.Union([TextDelta, InputJsonDelta, ThinkingDelta, SignatureDelta, OtherDelta]).annotate(
  {
    identifier: "MessagesBlockDelta"
  }
)

export type BlockDelta = typeof BlockDelta.Type

const ContentBlockDelta = Schema.Struct({
  type: Schema.Literal("content_block_delta"),
  index: BlockIndex,
  delta: BlockDelta
}).annotate({ identifier: "MessagesContentBlockDelta" })

const ContentBlockStop = Schema.Struct({
  type: Schema.Literal("content_block_stop"),
  index: BlockIndex
}).annotate({ identifier: "MessagesContentBlockStop" })

export const DeltaUsage = Usage.mapFields(Struct.assign({
  input_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount))
})).annotate({ identifier: "MessagesDeltaUsage" })

export type DeltaUsage = typeof DeltaUsage.Type

const MessageDelta = Schema.Struct({
  type: Schema.Literal("message_delta"),
  delta: Schema.Struct({
    container: Schema.optionalKey(Schema.NullOr(Schema.Json)),
    stop_details: Schema.optionalKey(Schema.NullOr(Schema.Json)),
    stop_reason: Schema.NullOr(StopReason),
    stop_sequence: Schema.optionalKey(Schema.NullOr(StopSequence))
  }),
  usage: DeltaUsage,
  context_management: Schema.optionalKey(Schema.NullOr(Schema.Json))
}).annotate({ identifier: "MessagesMessageDelta" })

const MessageStop = Schema.Struct({
  type: Schema.Literal("message_stop")
}).annotate({ identifier: "MessagesMessageStop" })

export const StreamEvent = Schema.Union([
  MessageStart,
  ContentBlockStart,
  ContentBlockDelta,
  ContentBlockStop,
  MessageDelta,
  MessageStop
]).annotate({ identifier: "MessagesStreamEvent" })

export type StreamEvent = typeof StreamEvent.Type

export const streamEventTypes: ReadonlySet<string> = new Set(
  StreamEvent.members.map((member) => member.fields.type.literal)
)

export const ErrorType = Schema.Literals([
  "invalid_request_error",
  "authentication_error",
  "billing_error",
  "permission_error",
  "not_found_error",
  "request_too_large",
  "rate_limit_error",
  "timeout_error",
  "api_error",
  "overloaded_error"
]).annotate({ identifier: "MessagesErrorType" })

export type ErrorType = typeof ErrorType.Type

export const ErrorBody = Schema.Struct({
  type: Schema.Literal("error"),
  error: Schema.Struct({
    type: ErrorType,
    message: Schema.String,
    code: ChatCompletions.ErrorCode
  }),
  request_id: Tokens.CallId
}).annotate({ identifier: "MessagesErrorBody" })

export type ErrorBody = typeof ErrorBody.Type

export const ErrorEnvelope = Schema.Struct({
  error: Schema.Struct({
    type: Schema.String,
    message: Schema.String
  })
}).annotate({ identifier: "MessagesErrorEnvelope" })

export type ErrorEnvelope = typeof ErrorEnvelope.Type

export const decodeRequest: (body: string) => Result.Result<Request, Schema.SchemaError> = WireJson.decode(Request)

export const decodeMessage: (body: string) => Result.Result<Message, Schema.SchemaError> = WireJson.decode(Message)

export const decodeStreamEvent: (data: string) => Result.Result<StreamEvent, Schema.SchemaError> = WireJson.decode(
  StreamEvent
)

export const decodeError: (body: string) => Result.Result<ErrorEnvelope, Schema.SchemaError> = WireJson.decode(
  ErrorEnvelope
)

export const errorTypeOf = (status: number): ErrorType =>
  Match.value(status).pipe(
    Match.when(400, (): ErrorType => "invalid_request_error"),
    Match.when(401, (): ErrorType => "authentication_error"),
    Match.when(402, (): ErrorType => "billing_error"),
    Match.when(403, (): ErrorType => "permission_error"),
    Match.when(404, (): ErrorType => "not_found_error"),
    Match.when(413, (): ErrorType => "request_too_large"),
    Match.when(429, (): ErrorType => "rate_limit_error"),
    Match.whenOr(408, 504, (): ErrorType => "timeout_error"),
    Match.when(529, (): ErrorType => "overloaded_error"),
    Match.orElse((): ErrorType => status >= 400 && status < 500 ? "invalid_request_error" : "api_error")
  )

const isErrorType = Schema.is(ErrorType)

const STATUSES: Record<ErrorType, number> = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  timeout_error: 504,
  api_error: 500,
  overloaded_error: 529
}

export const statusOf = (type: string): number => isErrorType(type) ? STATUSES[type] : 502

export const errorBody = (
  error: ChatCompletions.ErrorBody["error"],
  id: Tokens.CallId,
  type: ErrorType
): ErrorBody => ({
  type: "error",
  error: { type, message: error.message, code: error.code },
  request_id: id
})

const promptTooLong = ({ tokens, window }: ChatCompletions.ContextExceeded): string =>
  tokens !== undefined && window !== undefined
    ? `prompt is too long: ${tokens} tokens > ${window} maximum`
    : `prompt is too long for the model's context window${window === undefined ? "" : ` of ${window} tokens`}`

export const REQUEST_ID_HEADER = "request-id"

const encodeMessageJson = WireJson.encode(Message)

const encodeErrorJson = WireJson.encode(ErrorBody)

const encodeStreamEventJson = WireJson.encode(StreamEvent)

const encoder = new TextEncoder()

const sse = (name: string, data: string): Uint8Array => encoder.encode(`event: ${name}\ndata: ${data}\n\n`)

const PING = sse("ping", JSON.stringify({ type: "ping" }))

export const encodeEvent = (
  event: ClientRequest.Event,
  framing: ChatCompletions.Framing,
  id: Tokens.CallId
): Uint8Array => {
  const failed = (error: ChatCompletions.ErrorBody["error"]) => {
    const json = encodeErrorJson(errorBody(error, id, isErrorType(error.type) ? error.type : "api_error"))

    return framing === "Stream" ? sse("error", json) : encoder.encode(json)
  }

  return Match.valueTags(event, {
    Message: ({ message }) => encoder.encode(encodeMessageJson(message)),
    MessageEvent: ({ event: streamed }) => sse(streamed.type, encodeStreamEventJson(streamed)),
    Chunk: () => failed(ChatCompletions.malformedResponse.error),
    Whole: () => failed(ChatCompletions.malformedResponse.error),
    Failed: ({ error, exceeded }) =>
      failed(exceeded === undefined ? error.error : { ...error.error, message: promptTooLong(exceeded) }),
    // JSON allows whitespace before a value (RFC 8259, section 2), so a newline keeps a whole body's client from going idle.
    Keepalive: () => framing === "Stream" ? PING : encoder.encode("\n")
  })
}

export const encodeEvents =
  (framing: ChatCompletions.Framing, id: Tokens.CallId) =>
  <E, R>(events: Stream.Stream<ClientRequest.Event, E, R>): Stream.Stream<Uint8Array, E, R> =>
    Stream.map(events, (event) => encodeEvent(event, framing, id))

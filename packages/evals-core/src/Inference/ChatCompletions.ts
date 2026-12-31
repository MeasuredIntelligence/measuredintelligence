import { Array as Arr, BigDecimal, Match, Option, Predicate, Record, type Result, Schema, Stream } from "effect"
import { ModelName } from "../Ids.ts"
import { Name as ToolName } from "../internal/verifiersTool.ts"
import * as Time from "../Time.ts"
import * as Wire from "../Wire.ts"
import type * as ClientRequest from "./ClientRequest.ts"
import * as Coverage from "./Coverage.ts"
import * as Tokens from "./Tokens.ts"
import * as WireJson from "./WireJson.ts"

export const Text = Schema.String.pipe(Schema.brand("ChatCompletionsText")).annotate({
  identifier: "ChatCompletionsText"
})

export type Text = typeof Text.Type

export const ToolCallId = Schema.String.pipe(Schema.brand("ChatCompletionsToolCallId")).annotate({
  identifier: "ChatCompletionsToolCallId"
})

export type ToolCallId = typeof ToolCallId.Type

export const Arguments = Schema.String.pipe(Schema.brand("ChatCompletionsArguments")).annotate({
  identifier: "ChatCompletionsArguments"
})

export type Arguments = typeof Arguments.Type

const cacheControl = (after: string) =>
  Schema.optionalKey(Schema.Json).annotate({ description: `A cache breakpoint after ${after}.` })

const ContentPart = Wire.loose({
  type: Schema.String,
  cache_control: cacheControl("the part")
}).annotate({ identifier: "ChatCompletionsContentPart" })

export const Content = Schema.Union([Text, Schema.Array(ContentPart)]).annotate({
  identifier: "ChatCompletionsContent"
})

export type Content = typeof Content.Type

export const FunctionCall = Wire.loose({
  name: ToolName,
  arguments: Arguments
}).annotate({ identifier: "ChatCompletionsFunctionCall" })

export const ToolCall = Wire.loose({
  id: ToolCallId,
  type: Schema.optionalKey(Schema.String),
  function: Schema.optionalKey(FunctionCall)
}).annotate({ identifier: "ChatCompletionsToolCall" })

export type ToolCall = typeof ToolCall.Type

export const ReasoningDetail = Wire.loose({
  format: Schema.optionalKey(Schema.Json).annotate({
    description: "Whose reasoning the detail is, which only a model of that kind reads back."
  }),
  index: Schema.optionalKey(Schema.Json).annotate({ description: "Where a streamed detail's pieces join." }),
  id: Schema.optionalKey(Schema.Json).annotate({ description: "The detail's id." }),
  summary: Schema.optionalKey(Schema.Json).annotate({ description: "A summary of the detail's reasoning." })
}).annotate({ identifier: "ChatCompletionsReasoningDetail" })

export const Message = Wire.loose({
  role: Schema.String,
  content: Schema.optionalKey(Schema.NullOr(Content)),
  tool_calls: Schema.optionalKey(Schema.NullOr(Schema.Array(ToolCall))),
  tool_call_id: Schema.optionalKey(ToolCallId),
  cache_control: cacheControl("the message"),
  reasoning: Schema.optionalKey(Schema.Json).annotate({
    description: "An answer's reasoning, sent back as text with no signature."
  }),
  reasoning_content: Schema.optionalKey(Schema.Json).annotate({
    description: "An answer's reasoning, sent back as text with no signature, under the name some SDKs give it."
  }),
  reasoning_details: Schema.optionalKey(Schema.NullOr(Schema.Array(ReasoningDetail))).annotate({
    description: "An answer's reasoning, sent back as its details came."
  })
}).annotate({ identifier: "ChatCompletionsMessage" })

export type Message = typeof Message.Type

export const ToolDescription = Schema.String.pipe(Schema.brand("ChatCompletionsToolDescription")).annotate({
  identifier: "ChatCompletionsToolDescription"
})

export type ToolDescription = typeof ToolDescription.Type

export const FunctionDefinition = Wire.loose({
  name: ToolName,
  description: Schema.optionalKey(ToolDescription),
  parameters: Schema.optionalKey(Schema.JsonObject),
  strict: Schema.optionalKey(Schema.NullOr(Schema.Boolean))
}).annotate({ identifier: "ChatCompletionsFunctionDefinition" })

export type FunctionDefinition = typeof FunctionDefinition.Type

export const Tool = Wire.loose({
  type: Schema.String,
  function: Schema.optionalKey(FunctionDefinition),
  cache_control: cacheControl("the tool")
}).annotate({ identifier: "ChatCompletionsTool" })

export type Tool = typeof Tool.Type

export const Request = Wire.loose({
  model: ModelName,
  messages: Schema.Array(Message),
  tools: Schema.optionalKey(Schema.NullOr(Schema.Array(Tool))),
  stream: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  session_id: Schema.optionalKey(Schema.Json).annotate({
    description:
      "The session the request belongs to, as the `x-session-id` header names it; a value that isn't a valid "
      + "session id is ignored."
  }),
  provider: Schema.optionalKey(Schema.Json).annotate({
    description:
      "A routing preference: which providers may serve the request, where several could. A request that sets it "
      + "is served only where the org can pay for whichever provider it picks, and is refused otherwise."
  }),
  cache_control: cacheControl("the whole prompt")
}).annotate({ identifier: "ChatCompletionsChatCompletionRequest" })

export type Request = typeof Request.Type

const RULES = {
  model: "covered",
  messages: "covered",
  audio: "uncovered",
  frequency_penalty: "covered",
  function_call: "covered",
  functions: "covered",
  logit_bias: "covered",
  logprobs: "covered",
  max_completion_tokens: "covered",
  max_tokens: "covered",
  metadata: "covered",
  modalities: { coveredAt: [["text"]] },
  n: "covered",
  parallel_tool_calls: "covered",
  prediction: "covered",
  presence_penalty: "covered",
  prompt_cache_key: "covered",
  prompt_cache_retention: "covered",
  reasoning_effort: "covered",
  response_format: "covered",
  safety_identifier: "covered",
  seed: "covered",
  service_tier: { coveredAt: ["auto", "default"] },
  stop: "covered",
  store: "covered",
  stream: "covered",
  stream_options: "covered",
  temperature: "covered",
  tool_choice: "covered",
  tools: "covered",
  top_logprobs: "covered",
  top_p: "covered",
  user: "covered",
  verbosity: "covered",
  web_search_options: "uncovered"
} satisfies Coverage.Rules

export const standard: ReadonlyArray<string> = Record.keys(RULES)

const COVERED_TOOLS: ReadonlyArray<string> = ["function", "custom"]

const COVERED_PARTS: ReadonlyArray<string> = ["text", "image_url"]

const toolTypes = (tools: Request["tools"]): ReadonlyArray<string> =>
  Option.fromNullishOr(tools).pipe(
    Option.match({ onNone: () => [], onSome: (some) => some.map(({ type }) => type) })
  )

const partTypes = (content: Message["content"]): ReadonlyArray<string> =>
  Option.fromNullishOr(content).pipe(
    Option.match({
      onNone: () => [],
      onSome: (some) => Predicate.isString(some) ? [] : some.map(({ type }) => type)
    })
  )

export const uncovered = (request: Request): ReadonlyArray<string> => [
  ...Coverage.uncoveredKeys(RULES, request),
  ...Arr.dedupe([
    ...toolTypes(request.tools).filter((type) => !COVERED_TOOLS.includes(type)),
    ...request.messages.flatMap(({ content }) => partTypes(content)).filter((type) => !COVERED_PARTS.includes(type))
  ])
]

export const Usage = Schema.Struct({
  prompt_tokens: Tokens.TokenCount,
  completion_tokens: Tokens.TokenCount,
  total_tokens: Schema.optionalKey(Tokens.TokenCount),
  prompt_tokens_details: Schema.optionalKey(Schema.NullOr(Schema.Struct({
    cached_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount)),
    cache_write_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount)),
    cache_write_hour_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount)).annotate({
      description: "How many of `cache_write_tokens` were written to be kept for an hour."
    }),
    audio_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount))
  }))),
  completion_tokens_details: Schema.optionalKey(Schema.NullOr(Schema.Struct({
    reasoning_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount)),
    audio_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount)),
    accepted_prediction_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount)),
    rejected_prediction_tokens: Schema.optionalKey(Schema.NullOr(Tokens.TokenCount))
  }))),
  cost: Schema.optionalKey(Schema.NullOr(Tokens.ShownCostUsd)).annotate({
    description: "What the call costs, in USD."
  })
}).annotate({ identifier: "ChatCompletionsUsage" })

export type Usage = typeof Usage.Type

const said = {
  content: Schema.optionalKey(Schema.NullOr(Text)),
  refusal: Schema.optionalKey(Schema.NullOr(Text)),
  tool_calls: Schema.optionalKey(Schema.NullOr(Schema.Array(ToolCall))),
  audio: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  annotations: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Json))),
  reasoning: Schema.optionalKey(Schema.NullOr(Text)),
  reasoning_details: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Json)))
}

const ResponseMessage = Schema.Struct({
  role: Schema.String,
  ...said
}).annotate({ identifier: "ChatCompletionsResponseMessage" })

export const ChoiceIndex = Schema.Int.pipe(Schema.brand("ChatCompletionsChoiceIndex")).annotate({
  identifier: "ChatCompletionsChoiceIndex"
})

export const FinishReason = Schema.String.pipe(Schema.brand("ChatCompletionsFinishReason")).annotate({
  identifier: "ChatCompletionsFinishReason"
})

export type FinishReason = typeof FinishReason.Type

const Choice = Schema.Struct({
  index: ChoiceIndex,
  message: ResponseMessage,
  finish_reason: Schema.NullOr(FinishReason),
  logprobs: Schema.optionalKey(Schema.NullOr(Schema.Json))
}).annotate({ identifier: "ChatCompletionsChoice" })

export const CompletionId = Schema.String.pipe(Schema.brand("ChatCompletionsCompletionId")).annotate({
  identifier: "ChatCompletionsCompletionId"
})

export type CompletionId = typeof CompletionId.Type

const SystemFingerprint = Schema.String.pipe(Schema.brand("ChatCompletionsSystemFingerprint")).annotate({
  identifier: "ChatCompletionsSystemFingerprint"
})

const ServiceTier = Schema.String.pipe(Schema.brand("ChatCompletionsServiceTier")).annotate({
  identifier: "ChatCompletionsServiceTier"
})

const ownFields = {
  id: CompletionId,
  object: Schema.optionalKey(Schema.String),
  created: Schema.optionalKey(Time.EpochSeconds),
  model: ModelName,
  system_fingerprint: Schema.optionalKey(Schema.NullOr(SystemFingerprint)),
  service_tier: Schema.optionalKey(Schema.NullOr(ServiceTier))
}

export const Completion = Schema.Struct({
  ...ownFields,
  choices: Schema.Array(Choice),
  usage: Schema.optionalKey(Schema.NullOr(Usage))
}).annotate({ identifier: "ChatCompletionsChatCompletion" })

export type Completion = typeof Completion.Type

export const ToolCallIndex = Schema.Int.pipe(Schema.brand("ChatCompletionsToolCallIndex")).annotate({
  identifier: "ChatCompletionsToolCallIndex"
})

export const ToolCallDelta = Wire.loose({
  index: ToolCallIndex,
  id: Schema.optionalKey(ToolCallId),
  type: Schema.optionalKey(Schema.String),
  function: Schema.optionalKey(Wire.loose({
    name: Schema.optionalKey(ToolName),
    arguments: Schema.optionalKey(Arguments)
  }))
}).annotate({ identifier: "ChatCompletionsToolCallDelta" })

export type ToolCallDelta = typeof ToolCallDelta.Type

export const Delta = Schema.Struct({
  role: Schema.optionalKey(Schema.String),
  ...said,
  tool_calls: Schema.optionalKey(Schema.NullOr(Schema.Array(ToolCallDelta)))
}).annotate({ identifier: "ChatCompletionsDelta" })

export type Delta = typeof Delta.Type

export const ChunkChoice = Schema.Struct({
  index: ChoiceIndex,
  delta: Delta,
  finish_reason: Schema.optionalKey(Schema.NullOr(FinishReason)),
  logprobs: Schema.optionalKey(Schema.NullOr(Schema.Json))
}).annotate({ identifier: "ChatCompletionsChunkChoice" })

export type ChunkChoice = typeof ChunkChoice.Type

export const ErrorType = Schema.String.pipe(Schema.brand("ChatCompletionsErrorType")).annotate({
  identifier: "ChatCompletionsErrorType"
})

export type ErrorType = typeof ErrorType.Type

export const ErrorCode = Schema.String.pipe(Schema.brand("ChatCompletionsErrorCode")).annotate({
  identifier: "ChatCompletionsErrorCode"
})

export type ErrorCode = typeof ErrorCode.Type

const ErrorParam = Schema.String.pipe(Schema.brand("ChatCompletionsErrorParam")).annotate({
  identifier: "ChatCompletionsErrorParam"
})

const ErrorDetail = Schema.Struct({
  message: Schema.String,
  type: ErrorType,
  code: ErrorCode,
  param: Schema.optionalKey(Schema.NullOr(ErrorParam))
}).annotate({ identifier: "ChatCompletionsErrorDetail" })

export const Chunk = Schema.Struct({
  ...ownFields,
  choices: Schema.Array(ChunkChoice),
  usage: Schema.optionalKey(Schema.NullOr(Usage)),
  error: Schema.optionalKey(ErrorDetail)
}).annotate({ identifier: "ChatCompletionsChatCompletionChunk" })

export type Chunk = typeof Chunk.Type

export const decodeRequest: (body: string) => Result.Result<Request, Schema.SchemaError> = WireJson.decode(Request)

export const decodeCompletion: (body: string) => Option.Option<Completion> = WireJson.decodeOption(Completion)

export const decodeChunk: (data: string) => Option.Option<Chunk> = WireJson.decodeOption(Chunk)

const exactNumber = (_key: string, value: Schema.Json, context: { readonly source?: string } = {}) => {
  if (!Predicate.isNumber(value)) return value

  const original = Option.flatMap(Option.fromUndefinedOr(context.source), BigDecimal.fromString)
  const same = Option.zipWith(original, BigDecimal.fromNumber(value), BigDecimal.equals)

  if (Object.is(value, -0) || !Option.contains(same, true)) {
    throw new RangeError("A tool argument would change when encoded as a JSON number")
  }

  return value
}

const argumentDecoder = (options: { readonly reviver?: typeof exactNumber }) =>
  // oxlint-disable-next-line ambral/no-json-codec-alias -- function.arguments is JSON text inside a Chat Completions message, which the mirror keeps as the string it was sent
  Schema.decodeResult(Schema.fromJsonString(Schema.Json, options))

const argumentDecoders = {
  standard: argumentDecoder({}),
  exact: argumentDecoder({ reviver: exactNumber })
}

export const decodeArguments = (
  args: Arguments,
  numbers: keyof typeof argumentDecoders = "standard"
): Result.Result<Schema.Json, Schema.SchemaError> => argumentDecoders[numbers](args === "" ? "{}" : args)

export const Owner = Schema.String.pipe(Schema.brand("ChatCompletionsModelOwner")).annotate({
  identifier: "ChatCompletionsModelOwner"
})

const ListedModel = Schema.Struct({
  id: ModelName,
  object: Schema.Literal("model"),
  created: Time.EpochSeconds,
  owned_by: Owner
}).annotate({ identifier: "ChatCompletionsModel" })

export type ListedModel = typeof ListedModel.Type

export const ModelList = Schema.Struct({
  object: Schema.Literal("list"),
  data: Schema.Array(ListedModel)
}).annotate({
  identifier: "ChatCompletionsModelList",
  description: "The models the key's org can call, as OpenAI's SDKs and model pickers read a list of models."
})

export type ModelList = typeof ModelList.Type

export const ErrorBody = Schema.Struct({
  error: ErrorDetail
}).annotate({ identifier: "ChatCompletionsErrorBody" })

export type ErrorBody = typeof ErrorBody.Type

export type Framing = "Stream" | "Whole"

export const framingOf = (streamed: boolean): Framing => streamed ? "Stream" : "Whole"

export const contentType: Record<Framing, string> = {
  Stream: "text/event-stream",
  Whole: "application/json"
}

const encodeChunkJson = WireJson.encode(Chunk)

const encodeCompletionJson = WireJson.encode(Completion)

const encodeErrorJson = WireJson.encode(ErrorBody)

const encoder = new TextEncoder()

const sse = (data: string): Uint8Array => encoder.encode(`data: ${data}\n\n`)

const notChat = (framing: Framing): Uint8Array =>
  framing === "Stream" ? sse(encodeErrorJson(malformedResponse)) : encoder.encode(encodeErrorJson(malformedResponse))

export const encodeEvent = (event: ClientRequest.Event, framing: Framing): Uint8Array =>
  Match.valueTags(event, {
    Chunk: ({ chunk }) => sse(encodeChunkJson(chunk)),
    Whole: ({ completion }) => encoder.encode(encodeCompletionJson(completion)),
    Message: () => notChat(framing),
    MessageEvent: () => notChat(framing),
    Failed: ({ error }) => framing === "Stream" ? sse(encodeErrorJson(error)) : encoder.encode(encodeErrorJson(error)),
    // JSON allows whitespace before a value (RFC 8259, section 2), so a newline keeps a whole body's client from going idle.
    Keepalive: () => encoder.encode(framing === "Stream" ? ": keepalive\n\n" : "\n")
  })

export const encodeEvents =
  (framing: Framing) => <E, R>(events: Stream.Stream<ClientRequest.Event, E, R>): Stream.Stream<Uint8Array, E, R> => {
    const encoded = Stream.map(events, (event) => encodeEvent(event, framing))

    return framing === "Stream" ? Stream.concat(encoded, Stream.succeed(sse("[DONE]"))) : encoded
  }

export interface ErrorResponse<Status extends number = number> {
  readonly status: Status
  readonly body: ErrorBody
  readonly retryAfter?: Time.Seconds
}

export const invalidRequest = (message: string): ErrorResponse<400> => ({
  status: 400,
  body: { error: { message, type: ErrorType.make("invalid_request_error"), code: ErrorCode.make("invalid_request") } }
})

export const upstreamUnavailable: ErrorResponse<502> = {
  status: 502,
  body: {
    error: {
      message: "The model provider couldn't be reached. Try again.",
      type: ErrorType.make("server_error"),
      code: ErrorCode.make("upstream_unavailable")
    }
  }
}

export const malformedResponse: ErrorBody = {
  error: {
    message: "The model provider's answer couldn't be read.",
    type: ErrorType.make("server_error"),
    code: ErrorCode.make("malformed_response")
  }
}

export const ContextExceeded = Schema.Struct({
  tokens: Schema.optional(Tokens.TokenCount),
  window: Schema.optional(Tokens.TokenCount)
}).annotate({ identifier: "ChatCompletionsContextExceeded" })

export type ContextExceeded = typeof ContextExceeded.Type

export const contextLengthCode = ErrorCode.make("context_length_exceeded")

export const contextLengthExceeded = ({ tokens, window }: ContextExceeded): ErrorBody => ({
  error: {
    message: [
      window === undefined
        ? "Your messages exceed this model's context window."
        : `This model's maximum context length is ${window} tokens.`,
      ...(window === undefined || tokens === undefined ? [] : [`However, your messages resulted in ${tokens} tokens.`]),
      "Please reduce the length of the messages."
    ].join(" "),
    type: ErrorType.make("invalid_request_error"),
    code: contextLengthCode,
    param: ErrorParam.make("messages")
  }
})

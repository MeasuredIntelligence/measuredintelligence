import { DateTime, Match, Option, Predicate, Record, Result, Schema } from "effect"
import { Headers } from "effect/http"
import { ModelId, type ModelName } from "../Ids.ts"
import * as Time from "../Time.ts"
import * as Chat from "../Verifiers/Chat.ts"
import { type Assistant, Message } from "../Verifiers/Message.ts"
import type { ModelCall } from "../Verifiers/ModelCall.ts"
import { Tool } from "../Verifiers/Tool.ts"
import * as Wire from "../Wire.ts"
import * as ChatCompletions from "./ChatCompletions.ts"
import * as Messages from "./Messages.ts"
import * as ObservedResponse from "./ObservedResponse.ts"
import * as Settings from "./Settings.ts"
import * as Tokens from "./Tokens.ts"
import * as WireJson from "./WireJson.ts"

export const ClientRequest = Schema.TaggedUnion({
  ChatCompletions: { chat: ChatCompletions.Request },
  Messages: {
    messages: Messages.Request,
    version: Messages.Version,
    betas: Schema.optional(Schema.Array(Messages.Beta))
  }
}).annotate({ identifier: "InferenceClientRequest" })

export type ClientRequest = typeof ClientRequest.Type

export type Format = ClientRequest["_tag"]

export const modelOf = (clientRequest: ClientRequest): ModelName =>
  Match.valueTags(clientRequest, {
    ChatCompletions: ({ chat }) => chat.model,
    Messages: ({ messages }) => messages.model
  })

export const isStream = (clientRequest: ClientRequest): boolean =>
  Match.valueTags(clientRequest, {
    ChatCompletions: ({ chat }) => chat.stream === true,
    Messages: ({ messages }) => messages.stream === true
  })

export const bodyOf = (clientRequest: ClientRequest): ChatCompletions.Request | Messages.Request =>
  Match.valueTags(clientRequest, {
    ChatCompletions: ({ chat }) => chat,
    Messages: ({ messages }) => messages
  })

export const continues = (clientRequest: ClientRequest): boolean =>
  Match.valueTags(clientRequest, {
    ChatCompletions: ({ chat }) => chat.messages.some(({ role }) => role === "assistant"),
    Messages: ({ messages }) => messages.messages.some(({ role }) => role === "assistant")
  })

export const withModel = (clientRequest: ClientRequest, model: ModelName): ClientRequest =>
  Match.valueTags(clientRequest, {
    ChatCompletions: ({ chat }) => ClientRequest.cases.ChatCompletions.make({ chat: { ...chat, model } }),
    Messages: (sent) => ClientRequest.cases.Messages.make({ ...sent, messages: { ...sent.messages, model } })
  })

export const Event = Schema.TaggedUnion({
  Chunk: {
    chunk: ChatCompletions.Chunk,
    ...Tokens.Reported.fields,
    busy: Schema.optional(ObservedResponse.Busy)
  },
  Whole: {
    completion: ChatCompletions.Completion,
    ...Tokens.Reported.fields
  },
  Message: {
    message: Messages.Message,
    ...Tokens.Reported.fields
  },
  MessageEvent: {
    event: Messages.StreamEvent,
    ...Tokens.Reported.fields
  },
  Failed: {
    error: ChatCompletions.ErrorBody,
    status: Schema.optional(ObservedResponse.Status),
    busy: Schema.optional(ObservedResponse.Busy),
    exceeded: Schema.optional(ChatCompletions.ContextExceeded)
  },
  Keepalive: {}
}).annotate({ identifier: "InferenceEvent" })

export type Event = typeof Event.Type

export const keepalive = Event.cases.Keepalive.make({})

export const malformed = Event.cases.Failed.make({ error: ChatCompletions.malformedResponse })

export const contextExceeded = (exceeded: ChatCompletions.ContextExceeded): Event =>
  Event.cases.Failed.make({ error: ChatCompletions.contextLengthExceeded(exceeded), exceeded })

const parseJson = WireJson.decodeOption(Schema.Unknown)

const isJson = (body: string): boolean => Option.isSome(parseJson(body))

const EXCERPT_LENGTH = 200

export const unreadError = (status: number, body: string): Event =>
  Event.cases.Failed.make({
    error: {
      error: {
        message: isJson(body) ? `The model provider answered ${status}.` : body.slice(0, EXCERPT_LENGTH),
        type: ChatCompletions.ErrorType.make("upstream_error"),
        code: ChatCompletions.ErrorCode.make("upstream_error")
      }
    }
  })

export const Prompt = Schema.Struct({
  messages: Schema.Array(Message),
  tools: Schema.Array(Tool),
  settings: Schema.optional(Settings.Settings)
}).annotate({ identifier: "InferencePrompt" })

export type Prompt = typeof Prompt.Type

export class ProduceError extends Schema.TaggedError<ProduceError>()("ProduceError", {
  model: ModelId,
  reason: Schema.Literals([
    "Unavailable",
    "KeyRequired",
    "OutOfCredit",
    "Rejected",
    "Malformed",
    "NotRouted",
    "ZdrUnavailable"
  ]),
  rejection: Schema.optional(Schema.Struct({
    status: ObservedResponse.Status,
    error: ObservedResponse.Error,
    retryAfter: Schema.optional(Time.Seconds)
  })),
  cause: Schema.Defect()
}) {}

export interface Completion {
  readonly reply: Assistant
  readonly call: ModelCall
  readonly dropped?: ReadonlyArray<Settings.CapabilityName> | undefined
  readonly firstTokenMs?: Time.Millis | undefined
}

const isReasoningDetail = (item: { readonly [key: string]: Schema.Json }): boolean =>
  Predicate.isString(item["type"]) && item["type"].startsWith("reasoning.")

const withChatStateOnly = (message: Message): Message => {
  if (message.role !== "assistant" || message.provider_state == null) return message
  const kept = message.provider_state.filter(isReasoningDetail)

  return Wire.compact<Assistant>({ ...message, provider_state: kept.length === 0 ? undefined : kept })
}

export const chatRequestOf = (model: ModelName, prompt: Prompt, stream: boolean): ChatCompletions.Request =>
  Wire.compact<ChatCompletions.Request>({
    model,
    messages: prompt.messages.map((message) => Chat.messageToWire(withChatStateOnly(message))),
    tools: prompt.tools.length === 0 ? undefined : prompt.tools.map(Chat.toolToWire),
    stream
  })

export const CACHE_PROMPT_HEADER = "x-measured-cache-prompt"

export const FIT_HEADER = "x-measured-fit"

export const DROPPED_HEADER = "x-measured-dropped"

export const FlagHeader = Schema.Literal("true").annotate({ identifier: "InferenceFlagHeader" })

export const formatDropped = (dropped: ReadonlyArray<Settings.CapabilityName>): Option.Option<string> =>
  dropped.length === 0 ? Option.none() : Option.some(dropped.join(","))

export const droppedOf = (headers: Headers.Headers): ReadonlyArray<Settings.CapabilityName> =>
  Option.match(Headers.get(headers, DROPPED_HEADER), {
    onNone: () => [],
    onSome: (value) =>
      value.split(",").flatMap((part) => {
        const name = part.trim()

        return name === "" ? [] : [Settings.CapabilityName.make(name)]
      })
  })

const strippedExtraBody = (
  extra: Option.Option<Schema.Json>,
  keys: ReadonlyArray<string>
): Option.Option<Schema.Json> =>
  Option.flatMap(extra, (value) => {
    if (!Wire.isJsonObject(value)) return Option.some(value)
    const kept = Record.filter(value, (_, key) => !keys.includes(key))

    return Object.keys(kept).length === 0 ? Option.none() : Option.some(kept)
  })

export const stripChatCapabilities = (
  chat: ChatCompletions.Request,
  dropped: ReadonlyArray<Settings.CapabilityName>
): ChatCompletions.Request => {
  const keys = Settings.chatKeysFor(dropped)

  if (keys.length === 0) return chat

  return Wire.compact<ChatCompletions.Request>({
    ...chat,
    ...Record.fromEntries(keys.map((key) => [key, undefined] as const)),
    extra_body: Option.getOrUndefined(strippedExtraBody(Option.fromUndefinedOr(chat["extra_body"]), keys))
  })
}

export interface ProduceOptions {
  readonly cachePrompt?: boolean | undefined
  readonly fit?: boolean | undefined
  readonly stream?: boolean | undefined
}

/** An HTTP date as RFC 9110 has senders write one (IMF-fixdate): `Sun, 06 Nov 1994 08:49:37 GMT`. */
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/

export const retryAfter = (headers: Headers.Headers, at: Time.EpochMillis): Option.Option<Time.Seconds> =>
  Option.flatMap(Headers.get(headers, "retry-after"), (value) => {
    const text = value.trim()

    if (/^\d+$/.test(text)) return Option.some(Time.Seconds.make(Number(text)))

    if (!HTTP_DATE.test(text)) return Option.none()

    return Option.map(
      DateTime.make(text),
      (date) => Time.Seconds.make(Math.max(0, Math.ceil((DateTime.toEpochMillis(date) - at) / 1000)))
    )
  })

interface Answered {
  readonly model: ModelId
  readonly servedModel?: ModelName | undefined
  readonly clientRequest: ClientRequest
  readonly settings?: Settings.Settings | undefined
  readonly observed: ObservedResponse.ObservedResponse
  readonly startedAt: Time.EpochMillis
  readonly wait?: Time.Seconds | undefined
}

export const completionOf = (
  { clientRequest, model, observed, servedModel, settings, startedAt, wait }: Answered
): Result.Result<Completion, ProduceError> => {
  if (observed.status >= 400) {
    const error = observed.error ?? { code: ObservedResponse.ErrorCode.make(String(observed.status)), message: "" }

    return Result.fail(
      new ProduceError({
        model,
        reason: "Rejected",
        rejection: { status: observed.status, error, retryAfter: wait },
        cause: error
      })
    )
  }

  if (observed.response === undefined || observed.error !== undefined) {
    return Result.fail(new ProduceError({ model, reason: "Malformed", cause: observed.error }))
  }

  return Result.succeed({
    reply: observed.response.message,
    call: ObservedResponse.modelCall(
      clientRequest,
      servedModel ?? model,
      observed,
      startedAt,
      Option.fromUndefinedOr(settings)
    ),
    firstTokenMs: observed.firstTokenMs
  })
}

const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([408, 502, 504])

export const isTransient = (error: ProduceError): boolean =>
  error.reason === "Rejected" && error.rejection !== undefined && error.rejection.retryAfter === undefined &&
  TRANSIENT_STATUSES.has(error.rejection.status)

const CALLER_STATUSES: ReadonlySet<number> = new Set([401, 402, 403, 408, 429])

export const refuses = (error: ProduceError): boolean =>
  error.reason === "Rejected" && error.rejection !== undefined && error.rejection.status >= 400 &&
  error.rejection.status < 500 && !CALLER_STATUSES.has(error.rejection.status)

export const isPermanent = (error: ProduceError): boolean => error.reason === "ZdrUnavailable"

import { Array as Arr, Exit, Match, Option, Record, Schema } from "effect"
import type { ModelName } from "../Ids.ts"
import { Status } from "../internal/httpStatus.ts"
import * as Time from "../Time.ts"
import * as Anthropic from "../Verifiers/Anthropic.ts"
import * as Chat from "../Verifiers/Chat.ts"
import type { Error as ModelCallError, ModelCall } from "../Verifiers/ModelCall.ts"
import { Response } from "../Verifiers/Response.ts"
import type { Sampling } from "../Verifiers/Sampling.ts"
import type * as Tool from "../Verifiers/Tool.ts"
import type { Usage } from "../Verifiers/Usage.ts"
import * as Wire from "../Wire.ts"
import * as AnswerCheck from "./AnswerCheck.ts"
import * as ChatCompletions from "./ChatCompletions.ts"
import type * as ClientRequest from "./ClientRequest.ts"
import * as Messages from "./Messages.ts"
import * as Settings from "./Settings.ts"
import * as Tokens from "./Tokens.ts"

export { Status }

export const ERROR_CODE_MAX_LENGTH = 128

export const ErrorCode = Schema.String.check(Schema.isMaxLength(ERROR_CODE_MAX_LENGTH)).pipe(
  Schema.brand("ObservedResponseErrorCode")
).annotate({ identifier: "ObservedResponseErrorCode" })

export type ErrorCode = typeof ErrorCode.Type

export const Error = Schema.Struct({
  code: ErrorCode,
  message: Schema.String
}).annotate({ identifier: "ObservedResponseError" })

export type Error = typeof Error.Type

export const Busy = Schema.Struct({
  retryAfter: Schema.optional(Time.Seconds)
}).annotate({ identifier: "ObservedResponseBusy" })

export type Busy = typeof Busy.Type

export const ObservedResponse = Schema.Struct({
  status: Status,
  firstByteMs: Schema.optional(Time.Millis),
  firstTokenMs: Schema.optional(Time.Millis),
  durationMs: Time.Millis,
  error: Schema.optional(Error),
  response: Schema.optional(Response),
  tokens: Schema.optional(Tokens.Tokens),
  busy: Schema.optional(Busy),
  checked: Schema.optional(AnswerCheck.Checked),
  ...Tokens.Reported.fields
}).annotate({ identifier: "ObservedResponse" })

export type ObservedResponse = typeof ObservedResponse.Type

export type End = "done" | "failed" | "interrupted"

export const contextLengthCode = ErrorCode.make(ChatCompletions.contextLengthCode)

export const upstreamUnavailable: Error = {
  code: ErrorCode.make(ChatCompletions.upstreamUnavailable.body.error.code),
  message: "The provider's connection failed before the response ended"
}

const END_ERRORS = {
  done: undefined,
  failed: upstreamUnavailable,
  interrupted: { code: ErrorCode.make("client_closed"), message: "The client went away before the response ended" }
} satisfies { readonly [E in End]: Error | undefined }

export const endOf = (exit: Exit.Exit<unknown, unknown>): End => {
  if (Exit.isSuccess(exit)) return "done"

  return Exit.hasInterrupts(exit) ? "interrupted" : "failed"
}

export const malformed: Error = {
  code: ErrorCode.make(ChatCompletions.malformedResponse.error.code),
  message: ChatCompletions.malformedResponse.error.message
}

export interface State {
  readonly status: number
  readonly receivedAt: Time.EpochMillis
  readonly firstByteAt?: Time.EpochMillis | undefined
  readonly firstTokenAt?: Time.EpochMillis | undefined
  readonly parser: Chat.StreamParser
  readonly messagesParser?: Anthropic.StreamParser | undefined
  readonly whole?: ChatCompletions.Completion | undefined
  readonly message?: Messages.Message | undefined
  readonly error?: Error | undefined
  readonly busy?: Busy | undefined
  readonly reported: Tokens.Reported
}

export const start = (status: number, receivedAt: Time.EpochMillis): State => ({
  status,
  receivedAt,
  parser: Chat.emptyParser,
  reported: {}
})

const errorFrom = (error: ChatCompletions.ErrorBody["error"], status: number): Error => ({
  code: ErrorCode.make(error.code === "" || error.code.length > ERROR_CODE_MAX_LENGTH ? String(status) : error.code),
  message: error.message
})

const reportedAfter = (seen: Tokens.Reported, event: Tokens.Reported): Tokens.Reported => ({
  providerCost: event.providerCost ?? seen.providerCost,
  generationId: seen.generationId ?? event.generationId,
  servedBy: seen.servedBy ?? event.servedBy
})

const said = (text: Option.Option<string>): boolean => Option.exists(text, (t) => t !== "")

const isText = Schema.is(Messages.TextBlock)

const isRedacted = Schema.is(Messages.RedactedThinking)

const isToolUse = Schema.is(Messages.ToolUse)

const startsOutput = (block: Messages.ContentBlock): boolean =>
  isToolUse(block) || isRedacted(block) || (isText(block) && block.text !== "")

export const generates = (event: ClientRequest.Event): boolean =>
  Match.valueTags(event, {
    Chunk: ({ chunk }) =>
      chunk.choices.some(({ delta }) =>
        said(Option.fromNullishOr(delta.content)) || said(Option.fromNullishOr(delta.refusal)) ||
        said(Option.fromNullishOr(delta.reasoning)) ||
        Option.exists(Option.fromNullishOr(delta.reasoning_details), Arr.isReadonlyArrayNonEmpty) ||
        Option.exists(Option.fromNullishOr(delta.tool_calls), Arr.isReadonlyArrayNonEmpty) || delta.audio != null
      ),
    Whole: () => false,
    Message: () => false,
    MessageEvent: ({ event: streamed }) =>
      streamed.type === "content_block_delta" ||
      (streamed.type === "content_block_start" && startsOutput(streamed.content_block)),
    Failed: () => false,
    Keepalive: () => false
  })

export const feed = (state: State, event: ClientRequest.Event, at: Time.EpochMillis): State => {
  const seen: State = {
    ...state,
    firstByteAt: state.firstByteAt ?? at,
    firstTokenAt: state.firstTokenAt ?? (generates(event) ? at : undefined)
  }

  return Match.valueTags(event, {
    Chunk: (chunked): State => ({
      ...seen,
      parser: Chat.feed(seen.parser, chunked.chunk),
      error: seen.error ??
        (chunked.chunk.error === undefined ? undefined : errorFrom(chunked.chunk.error, seen.status)),
      busy: seen.busy ?? chunked.busy,
      reported: reportedAfter(seen.reported, chunked)
    }),
    Whole: (whole): State => ({
      ...seen,
      whole: whole.completion,
      reported: reportedAfter(seen.reported, whole)
    }),
    Message: (answered): State => ({
      ...seen,
      message: answered.message,
      reported: reportedAfter(seen.reported, answered)
    }),
    MessageEvent: (streamed): State => ({
      ...seen,
      messagesParser: Anthropic.feed(seen.messagesParser ?? Anthropic.emptyParser, streamed.event),
      reported: reportedAfter(seen.reported, streamed)
    }),
    Failed: ({ busy, error }): State => ({
      ...seen,
      error: seen.error ?? errorFrom(error.error, seen.status),
      busy: seen.busy ?? busy
    }),
    Keepalive: (): State => seen
  })
}

type Read = Pick<ObservedResponse, "response" | "tokens">

const read = (state: State, at: Time.EpochMillis): Read => {
  if (state.message !== undefined) {
    return {
      response: Anthropic.responseFromWire(state.message),
      tokens: Tokens.messagesTokensOf(state.message.usage)
    }
  }

  if (state.messagesParser !== undefined) {
    const { message } = state.messagesParser

    return {
      response: Option.getOrUndefined(Anthropic.finish(state.messagesParser)),
      tokens: message === undefined ? undefined : Tokens.messagesTokensOf(message.usage)
    }
  }

  if (state.whole !== undefined) {
    return Option.match(Chat.responseFromWire(state.whole), {
      onNone: () => ({}),
      onSome: (response) => ({
        response,
        tokens: Option.getOrUndefined(Option.map(Option.fromNullishOr(state.whole?.usage), Tokens.tokensOf))
      })
    })
  }

  return {
    response: state.parser.head === undefined ? undefined : Chat.finish(state.parser, at),
    tokens: Option.getOrUndefined(Option.map(Option.fromNullishOr(state.parser.usage), Tokens.tokensOf))
  }
}

const elapsed = (from: Time.EpochMillis, to: Time.EpochMillis): Time.Millis => Time.Millis.make(Math.max(0, to - from))

export const finish = (state: State, end: End, at: Time.EpochMillis): ObservedResponse => {
  const { response, tokens } = read(state, at)
  const unread = state.whole !== undefined && response === undefined ? malformed : undefined

  return {
    status: state.status,
    firstByteMs: state.firstByteAt === undefined ? undefined : elapsed(state.receivedAt, state.firstByteAt),
    firstTokenMs: state.firstTokenAt === undefined ? undefined : elapsed(state.receivedAt, state.firstTokenAt),
    durationMs: elapsed(state.receivedAt, at),
    error: state.error ?? unread ?? END_ERRORS[end],
    response,
    tokens,
    busy: state.busy,
    ...state.reported
  }
}

export const served = (observed: ObservedResponse): boolean =>
  observed.status >= 200 && observed.status < 300 && observed.error === undefined

export const checked = (observed: ObservedResponse, asked: AnswerCheck.Asked): ObservedResponse =>
  !served(observed) || observed.response === undefined ||
    !AnswerCheck.finished(Option.fromNullishOr(observed.response.finish_reason))
    ? observed
    : {
      ...observed,
      checked: AnswerCheck.check(
        asked,
        observed.response.message,
        Option.fromNullishOr(observed.response.finish_reason)
      )
    }

const settingsOf = (clientRequest: ClientRequest.ClientRequest): Settings.Settings =>
  Match.valueTags(clientRequest, {
    ChatCompletions: ({ chat }) =>
      Settings.readChat(Option.getOrElse(Chat.parseSampling(chat), (): Sampling => ({}))).settings,
    Messages: ({ messages }) => Settings.readMessages(messages).settings
  })

const strictFunctionsOf = (clientRequest: ClientRequest.ClientRequest): ReadonlyArray<Tool.Tool> =>
  Match.valueTags(clientRequest, {
    ChatCompletions: ({ chat }) =>
      (chat.tools ?? []).flatMap(({ function: fn, type }) =>
        type === "function" && fn?.strict === true
          ? [{ name: fn.name, parameters: fn.parameters ?? {}, strict: true }]
          : []
      ),
    Messages: ({ messages }) =>
      (messages.tools ?? []).flatMap((tool) =>
        (tool.type === undefined || tool.type === "custom") && tool["strict"] === true && tool.name !== undefined
          ? [{ name: tool.name, parameters: tool.input_schema ?? {}, strict: true }]
          : []
      )
  })

export const askedBy = (
  clientRequest: ClientRequest.ClientRequest,
  tools: Option.Option<ReadonlyArray<Tool.Tool>>
): AnswerCheck.Asked =>
  AnswerCheck.asked(
    Option.getOrElse(tools, () => strictFunctionsOf(clientRequest)),
    Option.fromUndefinedOr(settingsOf(clientRequest))
  )

export const checkedFor = (
  observed: ObservedResponse,
  clientRequest: ClientRequest.ClientRequest,
  tools: Option.Option<ReadonlyArray<Tool.Tool>>
): ObservedResponse => checked(observed, askedBy(clientRequest, tools))

export const answered = (
  error: ChatCompletions.ErrorResponse,
  receivedAt: Time.EpochMillis,
  at: Time.EpochMillis
): ObservedResponse => {
  const durationMs = elapsed(receivedAt, at)

  return {
    status: error.status,
    firstByteMs: durationMs,
    durationMs,
    error: { code: ErrorCode.make(error.body.error.code), message: error.body.error.message }
  }
}

const sent = (clientRequest: ClientRequest.ClientRequest) =>
  Match.valueTags(clientRequest, {
    ChatCompletions: ({ chat }) => ({
      endpoint: "/chat/completions",
      sampling: Option.getOrUndefined(Chat.parseSampling(chat))
    }),
    Messages: ({ messages }) => ({
      endpoint: "/v1/messages",
      sampling: Option.getOrUndefined(Anthropic.parseSampling(messages))
    })
  })

const writtenOf = (settings: Settings.Settings): Option.Option<Sampling> => {
  const written = Settings.toChat(settings)

  return Record.isEmptyRecord(written) ? Option.none() : Option.some(written)
}

export const modelCall = (
  clientRequest: ClientRequest.ClientRequest,
  model: ModelName,
  observed: ObservedResponse,
  startedAt: Time.EpochMillis,
  settings: Option.Option<Settings.Settings>
): ModelCall => {
  const { endpoint, sampling } = sent(clientRequest)

  return Wire.compact<ModelCall>({
    model,
    endpoint,
    sampling: Option.match(settings, {
      onNone: () => sampling,
      onSome: (sent) => Option.getOrUndefined(writtenOf(sent))
    }),
    time: { start: startedAt / 1000, end: (startedAt + observed.durationMs) / 1000 },
    finish_reason: observed.response?.finish_reason,
    usage: observed.response?.usage == null
      ? undefined
      : Wire.compact<Usage>({ ...observed.response.usage, cost: observed.providerCost }),
    error: observed.error === undefined ? undefined : Wire.compact<ModelCallError>({
      type: observed.error.code,
      message: observed.error.message,
      status_code: observed.status >= 400 ? observed.status : undefined
    })
  })
}

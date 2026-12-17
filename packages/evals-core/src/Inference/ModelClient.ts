import { Context, Effect, Layer, Match, Option, Record, type Redacted, Result, Stream } from "effect"
import { HttpBody, HttpClient, type HttpClientError, HttpClientRequest, type HttpClientResponse } from "effect/http"
import type { ModelId } from "../Ids.ts"
import * as Time from "../Time.ts"
import * as Wire from "../Wire.ts"
import * as ChatCompletions from "./ChatCompletions.ts"
import * as ClientRequest from "./ClientRequest.ts"
import * as EventStream from "./EventStream.ts"
import * as ObservedResponse from "./ObservedResponse.ts"
import * as Settings from "./Settings.ts"
import * as Tokens from "./Tokens.ts"
import * as WireJson from "./WireJson.ts"

export interface Request {
  readonly model: ModelId
  readonly prompt: ClientRequest.Prompt
  readonly options?: ClientRequest.ProduceOptions | undefined
}

export class ModelClient extends Context.Service<ModelClient, {
  readonly produce: (request: Request) => Effect.Effect<ClientRequest.Completion, ClientRequest.ProduceError>
}>()("@measuredintelligence/evals-core/Inference/ModelClient") {}

export interface MeasuredConfig {
  readonly apiKey: Redacted.Redacted<string>
  readonly baseUrl?: string | undefined
}

const DEFAULT_BASE_URL = "https://api.measured.dev"

const DONE = "[DONE]"

const encodeRequestBody = HttpBody.jsonSchema(ChatCompletions.Request)

const decodeErrorBody = WireJson.decodeOption(ChatCompletions.ErrorBody)

const GATEWAY_ERROR_REASONS: Readonly<Record<string, ClientRequest.ProduceError["reason"]>> = {
  insufficient_credit: "OutOfCredit",
  provider_key_required: "KeyRequired",
  zdr_unavailable: "ZdrUnavailable",
  model_not_offered: "NotRouted",
  model_not_found: "NotRouted"
}

const endpointOf = (baseUrl: Option.Option<string>): string =>
  `${Option.getOrElse(baseUrl, () => DEFAULT_BASE_URL).replace(/\/+$/, "")}/v1/chat/completions`

const named = (settings: Settings.Settings): Settings.Settings =>
  Option.match(Option.fromUndefinedOr(settings.output), {
    onNone: () => settings,
    onSome: Match.valueTags({
      Json: (json) =>
        json.name === undefined ? { ...settings, output: { ...json, name: Settings.DEFAULT_OUTPUT_NAME } } : settings,
      JsonObject: () => settings
    })
  })

const wireRequestOf = (
  model: ModelId,
  prompt: ClientRequest.Prompt,
  stream: boolean
): ChatCompletions.Request => {
  const base = ClientRequest.chatRequestOf(model, prompt, stream)

  return Option.match(Option.fromUndefinedOr(prompt.settings), {
    onNone: () => base,
    onSome: (settings) =>
      Wire.compact<ChatCompletions.Request>({
        ...base,
        ...Settings.wireKeys(Settings.toChat(named(settings)))
      })
  })
}

const providerCostOf = (usage: Option.Option<ChatCompletions.Usage>): Option.Option<Tokens.ProviderCostUsd> =>
  Option.flatMap(usage, ({ cost }) => Option.map(Option.fromNullishOr(cost), Tokens.ProviderCostUsd.make))

const sseDataEvent = (data: string): ClientRequest.Event =>
  Option.match(ChatCompletions.decodeChunk(data), {
    onSome: (chunk) =>
      ClientRequest.Event.cases.Chunk.make({
        chunk,
        providerCost: Option.getOrUndefined(providerCostOf(Option.fromNullishOr(chunk.usage)))
      }),
    onNone: () =>
      Option.match(decodeErrorBody(data), {
        onSome: (error) => ClientRequest.Event.cases.Failed.make({ error }),
        onNone: () => ClientRequest.malformed
      })
  })

const wholeBodyEvent = (status: number, text: string): ClientRequest.Event => {
  if (status >= 200 && status < 300) {
    return Option.match(ChatCompletions.decodeCompletion(text), {
      onSome: (completion) =>
        ClientRequest.Event.cases.Whole.make({
          completion,
          providerCost: Option.getOrUndefined(providerCostOf(Option.fromNullishOr(completion.usage)))
        }),
      onNone: () => ClientRequest.malformed
    })
  }

  return Option.match(decodeErrorBody(text), {
    onSome: (error) => ClientRequest.Event.cases.Failed.make({ error }),
    onNone: () => ClientRequest.unreadError(status, text)
  })
}

const eventsOf = (
  response: HttpClientResponse.HttpClientResponse
): Stream.Stream<ClientRequest.Event, HttpClientError.HttpClientError> => {
  if (EventStream.isEventStream(response.headers)) {
    return EventStream.split(response.stream).pipe(
      Stream.filter(Match.valueTags({ Comment: () => true, Data: ({ data }) => data !== DONE })),
      Stream.map(
        Match.valueTags({
          Comment: () => ClientRequest.keepalive,
          Data: ({ data }) => sseDataEvent(data)
        })
      )
    )
  }

  return EventStream.hold(response.stream).pipe(
    Stream.map(
      Match.valueTags({
        Padding: () => ClientRequest.keepalive,
        Ended: ({ text }) => wholeBodyEvent(response.status, text)
      })
    )
  )
}

const mapGatewayError = (error: ClientRequest.ProduceError): ClientRequest.ProduceError => {
  if (error.reason !== "Rejected" || error.rejection === undefined) return error

  return Option.match(Record.get(GATEWAY_ERROR_REASONS, error.rejection.error.code), {
    onNone: () => error,
    onSome: (reason) =>
      new ClientRequest.ProduceError({
        model: error.model,
        reason,
        rejection: error.rejection,
        cause: error.cause
      })
  })
}

export const layerMeasured = (config: MeasuredConfig): Layer.Layer<ModelClient, never, HttpClient.HttpClient> =>
  Layer.effect(
    ModelClient,
    Effect.gen(function*() {
      const client = yield* HttpClient.HttpClient
      const endpoint = endpointOf(Option.fromUndefinedOr(config.baseUrl))

      const produce = Effect.fn("ModelClient.produce")(
        function*({ model, options, prompt }: Request): Effect.fn.Return<
          ClientRequest.Completion,
          ClientRequest.ProduceError
        > {
          const stream = options?.stream ?? false
          const wireRequest = wireRequestOf(model, prompt, stream)

          const body = yield* encodeRequestBody(wireRequest).pipe(
            Effect.catchTag(
              "HttpBodyError",
              () => Effect.die(new Error(`ModelClient: couldn't encode request for ${model}`))
            )
          )

          const optionHeaders = Wire.compact<Record<string, string>>({
            [ClientRequest.CACHE_PROMPT_HEADER]: options?.cachePrompt === true ? "true" : undefined,
            [ClientRequest.FIT_HEADER]: options?.fit === true ? "true" : undefined
          })

          const httpRequest = HttpClientRequest.post(endpoint, { body }).pipe(
            HttpClientRequest.bearerToken(config.apiKey),
            HttpClientRequest.setHeaders(optionHeaders)
          )

          const unavailable = (cause: HttpClientError.HttpClientError) =>
            new ClientRequest.ProduceError({ model, reason: "Unavailable", cause })

          const startedAt = yield* Time.now
          const response = yield* client.execute(httpRequest).pipe(Effect.mapError(unavailable))

          const state = yield* Stream.runFoldEffect(
            eventsOf(response),
            () => ObservedResponse.start(response.status, startedAt),
            (current, event) => Effect.map(Time.now, (at) => ObservedResponse.feed(current, event, at))
          ).pipe(Effect.mapError(unavailable))

          const finishedAt = yield* Time.now
          const observed = ObservedResponse.finish(state, "done", finishedAt)
          const dropped = ClientRequest.droppedOf(response.headers)

          const sentSettings = Option.map(
            Option.fromUndefinedOr(prompt.settings),
            (settings) => dropped.length === 0 ? settings : Settings.without(settings, dropped)
          )

          const sentRequest = ClientRequest.stripChatCapabilities(wireRequest, dropped)

          const completed = ClientRequest.completionOf({
            model,
            clientRequest: ClientRequest.ClientRequest.cases.ChatCompletions.make({ chat: sentRequest }),
            settings: Option.getOrUndefined(sentSettings),
            observed,
            startedAt,
            wait: Option.getOrUndefined(ClientRequest.retryAfter(response.headers, finishedAt))
          })

          const completion = yield* Effect.fromResult(Result.mapError(completed, mapGatewayError))

          return dropped.length === 0 ? completion : { ...completion, dropped }
        }
      )

      return ModelClient.of({ produce })
    })
  )

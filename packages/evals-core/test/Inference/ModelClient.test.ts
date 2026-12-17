import { describe, expect, it } from "@effect/vitest"
import { ClientRequest, Ids, ModelClient, Settings, Tokens, Tool } from "@measuredintelligence/evals-core"
import { Cause, Effect, Exit, Layer, Match, Option, Redacted, Ref, Result, Schema } from "effect"
import { Headers, HttpClient, HttpClientError, type HttpClientRequest, HttpClientResponse } from "effect/http"

const MODEL = Ids.ModelId.make("dummy/model")

const API_KEY = Redacted.make("ambral_test_secret_key")

const PROMPT: ClientRequest.Prompt = {
  messages: [{ role: "user", content: "Hello" }],
  tools: []
}

const encoder = new TextEncoder()

const decoder = new TextDecoder()

interface Captured {
  readonly method: string
  readonly url: string
  readonly headers: Headers.Headers
  readonly body: Schema.Json | undefined
}

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Json))

const bodyJsonOf = (request: HttpClientRequest.HttpClientRequest): Option.Option<Schema.Json> =>
  Match.valueTags(request.body, {
    Uint8Array: ({ body }) => decodeJson(decoder.decode(body)),
    Empty: () => Option.none(),
    Raw: () => Option.none(),
    FormData: () => Option.none(),
    Stream: () => Option.none()
  })

const jsonResponse = (body: Schema.Json, status = 200, headers: Readonly<Record<string, string>> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  })

const sseResponse = (events: ReadonlyArray<string>, status = 200): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(event))
        }

        controller.close()
      }
    }),
    { status, headers: { "content-type": "text/event-stream; charset=utf-8" } }
  )

const wholeCompletion = (content: string) => ({
  id: "gen-1",
  object: "chat.completion",
  created: 1_760_000_000,
  model: "dummy/model",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16, cost: 0.0015 }
})

const runWith = (
  config: ModelClient.MeasuredConfig,
  request: ModelClient.Request,
  answer: (
    httpRequest: HttpClientRequest.HttpClientRequest
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>
) =>
  Effect.gen(function*() {
    const captured = yield* Ref.make<ReadonlyArray<Captured>>([])

    const client = HttpClient.make((httpRequest) =>
      Ref.update(captured, (all) => [
        ...all,
        {
          method: httpRequest.method,
          url: httpRequest.url,
          headers: httpRequest.headers,
          body: Option.getOrUndefined(bodyJsonOf(httpRequest))
        }
      ]).pipe(Effect.andThen(answer(httpRequest)))
    )

    const layer = ModelClient.layerMeasured(config).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)))

    const exit = yield* Effect.flatMap(ModelClient.ModelClient, (mc) => mc.produce(request)).pipe(
      Effect.provide(layer),
      Effect.exit
    )

    return { exit, requests: yield* Ref.get(captured) }
  })

describe("ModelClient.layerMeasured", () => {
  it.effect("sends a whole Chat Completions request to the canonical Gateway URL and preserves usage.cost", () =>
    Effect.gen(function*() {
      const { exit, requests } = yield* runWith(
        { apiKey: API_KEY },
        { model: MODEL, prompt: PROMPT },
        (req) => Effect.succeed(HttpClientResponse.fromWeb(req, jsonResponse(wholeCompletion("Hi there"))))
      )

      expect(requests).toHaveLength(1)
      const [sent] = requests
      expect(sent?.method).toBe("POST")
      expect(sent?.url).toBe("https://api.measured.dev/v1/chat/completions")
      expect(Headers.get(sent!.headers, "authorization")).toEqual(Option.some("Bearer ambral_test_secret_key"))
      expect(Headers.get(sent!.headers, "content-type")).toEqual(Option.some("application/json"))
      expect(sent?.body).toEqual({
        model: "dummy/model",
        messages: [{ role: "user", content: "Hello" }],
        stream: false
      })

      expect(Exit.isSuccess(exit)).toBe(true)

      if (Exit.isSuccess(exit)) {
        expect(exit.value.reply).toEqual({ role: "assistant", content: "Hi there" })
        expect(exit.value.firstTokenMs).toBeUndefined()
        expect(exit.value.call).toMatchObject({
          model: "dummy/model",
          endpoint: "/chat/completions",
          finish_reason: "stop",
          usage: {
            prompt_tokens: 12,
            completion_tokens: 4,
            cost: 0.0015
          }
        })
      }
    }))

  it.effect("normalizes baseUrl trailing slashes before appending /v1/chat/completions", () =>
    Effect.gen(function*() {
      for (const baseUrl of ["https://gateway.test", "https://gateway.test/", "https://gateway.test///"]) {
        const { exit, requests } = yield* runWith(
          { apiKey: API_KEY, baseUrl },
          { model: MODEL, prompt: PROMPT },
          (req) => Effect.succeed(HttpClientResponse.fromWeb(req, jsonResponse(wholeCompletion("Ok"))))
        )

        expect(Exit.isSuccess(exit)).toBe(true)
        expect(requests[0]?.url).toBe("https://gateway.test/v1/chat/completions")
      }
    }))

  it.effect("streams SSE chunks, skips keepalive comments and [DONE], and preserves usage.cost", () =>
    Effect.gen(function*() {
      const sse = sseResponse([
        ": keepalive\n\n",
        `data: ${
          JSON.stringify({
            id: "gen-2",
            created: 1_760_000_000,
            model: "dummy/model",
            choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]
          })
        }\n\n`,
        `data: ${
          JSON.stringify({
            id: "gen-2",
            created: 1_760_000_000,
            model: "dummy/model",
            choices: [{ index: 0, delta: { content: "Hel" }, finish_reason: null }]
          })
        }\n\n`,
        ": OPENROUTER PROCESSING\n\n",
        `data: ${
          JSON.stringify({
            id: "gen-2",
            created: 1_760_000_000,
            model: "dummy/model",
            choices: [{ index: 0, delta: { content: "lo" }, finish_reason: "stop" }]
          })
        }\n\n`,
        `data: ${
          JSON.stringify({
            id: "gen-2",
            created: 1_760_000_000,
            model: "dummy/model",
            choices: [],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0025 }
          })
        }\n\n`,
        "data: [DONE]\n\n"
      ])

      const { exit, requests } = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        { model: MODEL, prompt: PROMPT, options: { stream: true } },
        (req) => Effect.succeed(HttpClientResponse.fromWeb(req, sse))
      )

      expect(requests[0]?.body).toEqual({
        model: "dummy/model",
        messages: [{ role: "user", content: "Hello" }],
        stream: true
      })

      expect(Exit.isSuccess(exit)).toBe(true)

      if (Exit.isSuccess(exit)) {
        expect(exit.value.reply).toEqual({ role: "assistant", content: "Hello" })
        expect(exit.value.firstTokenMs).toBeDefined()
        expect(exit.value.call).toMatchObject({
          model: "dummy/model",
          endpoint: "/chat/completions",
          finish_reason: "stop",
          usage: {
            prompt_tokens: 10,
            completion_tokens: 2,
            cost: 0.0025
          }
        })
      }
    }))

  it.effect(
    "flattens Off, Auto, and Budget reasoning to top-level wire keys while keeping ModelCall.sampling canonical",
    () =>
      Effect.gen(function*() {
        const cases: ReadonlyArray<{
          readonly label: string
          readonly reasoning: Settings.Reasoning
          readonly wireReasoning: Schema.JsonObject
          readonly canonicalSampling: Schema.JsonObject
        }> = [
          {
            label: "Off",
            reasoning: Settings.Reasoning.cases.Off.make({}),
            wireReasoning: { reasoning: { enabled: false } },
            canonicalSampling: { extra_body: { reasoning: { enabled: false } } }
          },
          {
            label: "Auto",
            reasoning: Settings.Reasoning.cases.Auto.make({}),
            wireReasoning: { reasoning: { enabled: true } },
            canonicalSampling: { extra_body: { reasoning: { enabled: true } } }
          },
          {
            label: "Budget",
            reasoning: Settings.Reasoning.cases.Budget.make({ tokens: Tokens.TokenCount.make(2048) }),
            wireReasoning: { reasoning: { max_tokens: 2048 } },
            canonicalSampling: { extra_body: { reasoning: { max_tokens: 2048 } } }
          },
          {
            label: "Effort",
            reasoning: Settings.Reasoning.cases.Effort.make({ level: "high" }),
            wireReasoning: { reasoning_effort: "high" },
            canonicalSampling: { reasoning_effort: "high" }
          }
        ]

        for (const { canonicalSampling, label, reasoning, wireReasoning } of cases) {
          const { exit, requests } = yield* runWith(
            { apiKey: API_KEY, baseUrl: "https://gateway.test" },
            {
              model: MODEL,
              prompt: {
                ...PROMPT,
                settings: {
                  reasoning,
                  temperature: 0.25,
                  maxTokens: Tokens.TokenCount.make(512)
                }
              }
            },
            (req) => Effect.succeed(HttpClientResponse.fromWeb(req, jsonResponse(wholeCompletion("Ok"))))
          )

          expect(requests[0]?.body, label).toEqual({
            model: "dummy/model",
            messages: [{ role: "user", content: "Hello" }],
            stream: false,
            temperature: 0.25,
            max_tokens: 512,
            ...wireReasoning
          })

          expect(Exit.isSuccess(exit), label).toBe(true)

          if (Exit.isSuccess(exit)) {
            expect(exit.value.call.sampling, label).toEqual({
              temperature: 0.25,
              max_tokens: 512,
              ...canonicalSampling
            })
          }
        }
      })
  )

  it.effect(
    "defaults unnamed Output.Json name to output on the wire while keeping canonical sampling and preserving named schemas",
    () =>
      Effect.gen(function*() {
        const schema = Settings.JsonSchema.make({
          type: "object",
          properties: { verdict: { type: "string" } },
          required: ["verdict"],
          additionalProperties: false
        })

        const unnamed = yield* runWith(
          { apiKey: API_KEY, baseUrl: "https://gateway.test" },
          {
            model: MODEL,
            prompt: {
              ...PROMPT,
              settings: { output: Settings.Output.cases.Json.make({ schema, strict: true }) }
            }
          },
          (req) =>
            Effect.succeed(HttpClientResponse.fromWeb(req, jsonResponse(wholeCompletion("{\"verdict\":\"pass\"}"))))
        )

        expect(unnamed.requests[0]?.body).toEqual({
          model: "dummy/model",
          messages: [{ role: "user", content: "Hello" }],
          stream: false,
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "output",
              schema: {
                type: "object",
                properties: { verdict: { type: "string" } },
                required: ["verdict"],
                additionalProperties: false
              },
              strict: true
            }
          }
        })

        expect(Exit.isSuccess(unnamed.exit)).toBe(true)

        if (Exit.isSuccess(unnamed.exit)) {
          expect(unnamed.exit.value.call.sampling).toEqual({
            response_format: {
              type: "json_schema",
              json_schema: {
                schema: {
                  type: "object",
                  properties: { verdict: { type: "string" } },
                  required: ["verdict"],
                  additionalProperties: false
                },
                strict: true
              }
            }
          })
        }

        const named = yield* runWith(
          { apiKey: API_KEY, baseUrl: "https://gateway.test" },
          {
            model: MODEL,
            prompt: {
              ...PROMPT,
              tools: [{
                name: Tool.Name.make("lookup"),
                description: "Look up an order",
                parameters: { type: "object", properties: { id: { type: "string" } } }
              }],
              settings: {
                output: Settings.Output.cases.Json.make({
                  name: Settings.OutputName.make("verdict_schema"),
                  schema,
                  strict: false
                })
              }
            }
          },
          (req) =>
            Effect.succeed(HttpClientResponse.fromWeb(req, jsonResponse(wholeCompletion("{\"verdict\":\"pass\"}"))))
        )

        expect(named.requests[0]?.body).toEqual({
          model: "dummy/model",
          messages: [{ role: "user", content: "Hello" }],
          tools: [{
            type: "function",
            function: {
              name: "lookup",
              description: "Look up an order",
              parameters: { type: "object", properties: { id: { type: "string" } } }
            }
          }],
          stream: false,
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "verdict_schema",
              schema: {
                type: "object",
                properties: { verdict: { type: "string" } },
                required: ["verdict"],
                additionalProperties: false
              },
              strict: false
            }
          }
        })
      })
  )

  it.effect("maps all five Gateway refusal codes and preserves rejection and retryAfter on mapped and fallback errors", () =>
    Effect.gen(function*() {
      const cases: ReadonlyArray<{
        readonly status: number
        readonly code: string
        readonly message: string
        readonly expectedReason: ClientRequest.ProduceError["reason"]
        readonly headers?: Readonly<Record<string, string>>
        readonly expectedRetryAfter?: number
      }> = [
        {
          status: 402,
          code: "insufficient_credit",
          message: "This org is out of credits.",
          expectedReason: "OutOfCredit",
          headers: { "retry-after": "15" },
          expectedRetryAfter: 15
        },
        {
          status: 402,
          code: "provider_key_required",
          message: "Add your provider key.",
          expectedReason: "KeyRequired"
        },
        {
          status: 403,
          code: "zdr_unavailable",
          message: "No zero-retention provider serves this model.",
          expectedReason: "ZdrUnavailable"
        },
        {
          status: 400,
          code: "model_not_offered",
          message: "Ambral has no price for this model.",
          expectedReason: "NotRouted"
        },
        {
          status: 404,
          code: "model_not_found",
          message: "Model not found.",
          expectedReason: "NotRouted"
        },
        {
          status: 429,
          code: "starter_rate_limit_exceeded",
          message: "Slow down.",
          expectedReason: "Rejected",
          headers: { "retry-after": "60" },
          expectedRetryAfter: 60
        }
      ]

      for (const item of cases) {
        const { exit } = yield* runWith(
          { apiKey: API_KEY, baseUrl: "https://gateway.test" },
          { model: MODEL, prompt: PROMPT },
          (req) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                req,
                jsonResponse(
                  { error: { message: item.message, type: "invalid_request_error", code: item.code } },
                  item.status,
                  item.headers
                )
              )
            )
        )

        expect(Exit.isFailure(exit), item.code).toBe(true)

        if (Exit.isFailure(exit)) {
          const failure = Option.getOrThrow(Cause.findErrorOption(exit.cause))

          expect(failure.model, item.code).toBe("dummy/model")
          expect(failure.reason, item.code).toBe(item.expectedReason)
          expect(failure.rejection, item.code).toEqual({
            status: item.status,
            error: { code: item.code, message: item.message },
            retryAfter: item.expectedRetryAfter
          })
        }
      }
    }))

  it.effect("falls back to unreadError for plain-text 200-char excerpts and non-ErrorBody JSON payloads", () =>
    Effect.gen(function*() {
      const longText = `upstream gateway timeout ${"x".repeat(300)}`

      const plainText = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        { model: MODEL, prompt: PROMPT },
        (req) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              req,
              new Response(longText, { status: 502, headers: { "content-type": "text/plain" } })
            )
          )
      )

      expect(Exit.isFailure(plainText.exit)).toBe(true)

      if (Exit.isFailure(plainText.exit)) {
        const failure = Option.getOrThrow(Cause.findErrorOption(plainText.exit.cause))

        expect(failure.reason).toBe("Rejected")
        expect(failure.rejection).toEqual({
          status: 502,
          error: { code: "upstream_error", message: longText.slice(0, 200) },
          retryAfter: undefined
        })
      }

      const otherJson = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        { model: MODEL, prompt: PROMPT },
        (req) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(req, jsonResponse({ detail: "secret raw upstream json" }, 503))
          )
      )

      expect(Exit.isFailure(otherJson.exit)).toBe(true)

      if (Exit.isFailure(otherJson.exit)) {
        const failure = Option.getOrThrow(Cause.findErrorOption(otherJson.exit.cause))

        expect(failure.reason).toBe("Rejected")
        expect(failure.rejection).toEqual({
          status: 503,
          error: { code: "upstream_error", message: "The model provider answered 503." },
          retryAfter: undefined
        })
      }
    }))

  it.effect("fails with Malformed on mid-stream SSE ErrorBody and malformed SSE data", () =>
    Effect.gen(function*() {
      const midStreamError = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        { model: MODEL, prompt: PROMPT, options: { stream: true } },
        (req) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              req,
              sseResponse([
                `data: ${
                  JSON.stringify({
                    id: "gen-3",
                    model: "dummy/model",
                    choices: [{ index: 0, delta: { content: "Partial" }, finish_reason: null }]
                  })
                }\n\n`,
                `data: ${
                  JSON.stringify({
                    error: {
                      message: "Upstream interrupted mid-stream",
                      type: "server_error",
                      code: "upstream_interrupted"
                    }
                  })
                }\n\n`
              ])
            )
          )
      )

      expect(Exit.isFailure(midStreamError.exit)).toBe(true)

      if (Exit.isFailure(midStreamError.exit)) {
        const failure = Option.getOrThrow(Cause.findErrorOption(midStreamError.exit.cause))

        expect(failure.reason).toBe("Malformed")
        expect(failure.cause).toEqual({ code: "upstream_interrupted", message: "Upstream interrupted mid-stream" })
      }

      const malformedChunk = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        { model: MODEL, prompt: PROMPT, options: { stream: true } },
        (req) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(req, sseResponse(["data: {not-valid-json\n\n"]))
          )
      )

      expect(Exit.isFailure(malformedChunk.exit)).toBe(true)

      if (Exit.isFailure(malformedChunk.exit)) {
        const failure = Option.getOrThrow(Cause.findErrorOption(malformedChunk.exit.cause))

        expect(failure.reason).toBe("Malformed")
        expect(failure.cause).toMatchObject({ code: "malformed_response" })
      }
    }))

  it.effect("maps request and mid-stream transport failures to Unavailable", () =>
    Effect.gen(function*() {
      const requestFailed = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        { model: MODEL, prompt: PROMPT },
        (req) =>
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request: req, description: "connection refused" })
            })
          )
      )

      expect(Exit.isFailure(requestFailed.exit)).toBe(true)

      if (Exit.isFailure(requestFailed.exit)) {
        const failure = Option.getOrThrow(Cause.findErrorOption(requestFailed.exit.cause))
        expect(failure.reason).toBe("Unavailable")
      }

      const streamFailed = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        { model: MODEL, prompt: PROMPT, options: { stream: true } },
        (req) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              req,
              new Response(
                new ReadableStream({
                  start(controller) {
                    controller.enqueue(
                      encoder.encode(
                        `data: ${
                          JSON.stringify({
                            id: "gen-4",
                            model: "dummy/model",
                            choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: null }]
                          })
                        }\n\n`
                      )
                    )
                    controller.error(new Error("socket closed"))
                  }
                }),
                { status: 200, headers: { "content-type": "text/event-stream" } }
              )
            )
          )
      )

      expect(Exit.isFailure(streamFailed.exit)).toBe(true)

      if (Exit.isFailure(streamFailed.exit)) {
        const failure = Option.getOrThrow(Cause.findErrorOption(streamFailed.exit.cause))
        expect(failure.reason).toBe("Unavailable")
      }
    }))

  it.effect("dies with a content-free message naming only the model when request encoding fails", () =>
    Effect.gen(function*() {
      const secretText = "private user message that must not leak"

      const { exit } = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        {
          model: MODEL,
          prompt: {
            messages: [{ role: "user", content: secretText }],
            tools: [],
            settings: { temperature: Number.NaN }
          }
        },
        () => Effect.die(new Error("transport must not be reached"))
      )

      expect(Exit.isFailure(exit)).toBe(true)

      if (Exit.isFailure(exit)) {
        const defect = Result.getOrThrow(Cause.findDefect(exit.cause))
        const message = defect instanceof Error ? defect.message : String(defect)

        expect(message).toBe("ModelClient: couldn't encode request for dummy/model")
        expect(message).not.toContain(secretText)
      }
    }))

  it.effect("sends x-measured-cache-prompt and x-measured-fit only when enabled, and applies x-measured-dropped to the completion", () =>
    Effect.gen(function*() {
      const promptWithSettings: ClientRequest.Prompt = {
        messages: [{ role: "user", content: "Return JSON" }],
        tools: [],
        settings: {
          reasoning: Settings.Reasoning.cases.Effort.make({ level: "high" }),
          output: Settings.Output.cases.Json.make({
            name: Settings.OutputName.make("verdict"),
            schema: Settings.JsonSchema.make({ type: "object" }),
            strict: true
          }),
          temperature: 0.2
        }
      }

      const fitted = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        { model: MODEL, prompt: promptWithSettings, options: { cachePrompt: true, fit: true } },
        (req) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              req,
              jsonResponse(wholeCompletion("Plain text"), 200, {
                [ClientRequest.DROPPED_HEADER]: "reasoning.effort,output.json"
              })
            )
          )
      )

      const [fittedReq] = fitted.requests
      expect(Headers.get(fittedReq!.headers, ClientRequest.CACHE_PROMPT_HEADER)).toEqual(Option.some("true"))
      expect(Headers.get(fittedReq!.headers, ClientRequest.FIT_HEADER)).toEqual(Option.some("true"))
      expect(Exit.isSuccess(fitted.exit)).toBe(true)

      if (Exit.isSuccess(fitted.exit)) {
        expect(fitted.exit.value.dropped).toEqual(["reasoning.effort", "output.json"])
        expect(fitted.exit.value.call.sampling).toEqual({ temperature: 0.2 })
      }

      const plain = yield* runWith(
        { apiKey: API_KEY, baseUrl: "https://gateway.test" },
        { model: MODEL, prompt: promptWithSettings, options: { cachePrompt: false, fit: false } },
        (req) => Effect.succeed(HttpClientResponse.fromWeb(req, jsonResponse(wholeCompletion("Plain text"))))
      )

      const [plainReq] = plain.requests
      expect(Headers.get(plainReq!.headers, ClientRequest.CACHE_PROMPT_HEADER)).toEqual(Option.none())
      expect(Headers.get(plainReq!.headers, ClientRequest.FIT_HEADER)).toEqual(Option.none())
      expect(Exit.isSuccess(plain.exit)).toBe(true)

      if (Exit.isSuccess(plain.exit)) {
        expect(plain.exit.value.dropped).toBeUndefined()
        expect(plain.exit.value.call.sampling).toMatchObject({
          reasoning_effort: "high",
          temperature: 0.2
        })
      }
    }))
})

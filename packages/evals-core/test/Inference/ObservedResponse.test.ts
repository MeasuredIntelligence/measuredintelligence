import { describe, expect, it } from "@effect/vitest"
import {
  AnswerCheck,
  ChatCompletions,
  ClientRequest,
  EventStream,
  Ids,
  Messages,
  ObservedResponse,
  type Response,
  Settings,
  Time,
  Tokens,
  Tool
} from "@measuredintelligence/evals-core"
import { anthropicResponses } from "@measuredintelligence/evals-core/fixtures/verifiers/anthropic"
import { chatResponses, stream } from "@measuredintelligence/evals-core/fixtures/verifiers/chatResponses"
import { Cause, Effect, Exit, Match, Option, Result, Schema, Stream, Struct } from "effect"

const encoder = new TextEncoder()

const decodeCompletion = Schema.decodeUnknownResult(Schema.fromJsonString(ChatCompletions.Completion))

const decodeMessage = Schema.decodeUnknownResult(Schema.fromJsonString(Messages.Message))

const decodeMessagesError = Schema.decodeUnknownResult(Schema.fromJsonString(Messages.ErrorBody))

const decodeStreamEvent = Schema.decodeUnknownResult(Schema.fromJsonString(Messages.StreamEvent))

const splitCost = <U extends { readonly cost?: number | null | undefined }>(usage: U) => ({
  usage: Struct.omit(usage, ["cost"]),
  providerCost: usage.cost == null ? undefined : Tokens.ProviderCostUsd.make(usage.cost)
})

const failedMessagesEvent = (body: string) =>
  Result.map(decodeMessagesError(body), ({ error }) =>
    ClientRequest.Event.cases.Failed.make({
      error: { error: { ...error, type: ChatCompletions.ErrorType.make(error.type) } }
    }))

const sseEventOf = (data: string, named: Option.Option<string>): ClientRequest.Event => {
  const name = Option.getOrUndefined(named)

  if (name === "ping") return ClientRequest.keepalive

  const parsed: Result.Result<ClientRequest.Event, Schema.SchemaError> = name === "error"
    ? failedMessagesEvent(data)
    : name !== undefined
    ? Result.map(decodeStreamEvent(data), (streamed) => {
      if (streamed.type !== "message_delta") return ClientRequest.Event.cases.MessageEvent.make({ event: streamed })
      const { providerCost, usage } = splitCost(streamed.usage)

      return ClientRequest.Event.cases.MessageEvent.make({ event: { ...streamed, usage }, providerCost })
    })
    : Result.map(Schema.decodeUnknownResult(Schema.fromJsonString(ChatCompletions.Chunk))(data), (item) => {
      if (item.usage == null) return ClientRequest.Event.cases.Chunk.make({ chunk: item })
      const { providerCost, usage } = splitCost(item.usage)

      return ClientRequest.Event.cases.Chunk.make({ chunk: { ...item, usage }, providerCost })
    })

  return Result.getOrElse(
    parsed,
    () => ClientRequest.Event.cases.Failed.make({ error: ChatCompletions.malformedResponse })
  )
}

const eventsOf = (
  _status: number,
  contentType: string,
  chunks: ReadonlyArray<string>
): ReadonlyArray<ClientRequest.Event> => {
  if (contentType.includes("text/event-stream")) {
    return Effect.runSync(
      Stream.runCollect(EventStream.split(Stream.fromIterable(chunks.map((c) => encoder.encode(c)))))
    ).flatMap((event) =>
      Match.valueTags(event, {
        Comment: () => [ClientRequest.keepalive],
        Data: ({ data, event: name }) => data === "[DONE]" ? [] : [sseEventOf(data, Option.fromUndefinedOr(name))]
      })
    )
  }

  const body = chunks.join("")

  const parsed = Result.orElse(
    Result.map(decodeCompletion(body), (completion) => {
      if (completion.usage == null) return ClientRequest.Event.cases.Whole.make({ completion })
      const { providerCost, usage } = splitCost(completion.usage)

      return ClientRequest.Event.cases.Whole.make({ completion: { ...completion, usage }, providerCost })
    }),
    () =>
      Result.map(decodeMessage(body), (message) => {
        const { providerCost, usage } = splitCost(message.usage)

        return ClientRequest.Event.cases.Message.make({ message: { ...message, usage }, providerCost })
      })
  )

  return [
    Result.getOrElse(parsed, () => ClientRequest.Event.cases.Failed.make({ error: ChatCompletions.malformedResponse }))
  ]
}

const SSE = "text/event-stream"

const JSON_TYPE = "application/json"

const receivedAt = Time.EpochMillis.make(1_760_000_000_000)

const after = (ms: number) => Time.EpochMillis.make(receivedAt + ms)

const observeEvents = (
  status: number,
  events: ReadonlyArray<ClientRequest.Event>,
  end: ObservedResponse.End = "done"
) => {
  const state = events.reduce(
    (s, event, i) => ObservedResponse.feed(s, event, after(10 + i)),
    ObservedResponse.start(status, receivedAt)
  )

  return ObservedResponse.finish(state, end, after(100))
}

const observe = (
  status: number,
  contentType: string,
  chunks: ReadonlyArray<string>,
  end: ObservedResponse.End = "done"
) => observeEvents(status, eventsOf(status, contentType, chunks), end)

const data = (value: ChatCompletions.Chunk) => `data: ${JSON.stringify(value)}\n\n`

const decodeChunk = Schema.decodeSync(ChatCompletions.Chunk)

const chunk = (
  choices: ReadonlyArray<typeof ChatCompletions.ChunkChoice.Encoded>,
  extra: Partial<typeof ChatCompletions.Chunk.Encoded> = {}
): ChatCompletions.Chunk => decodeChunk({ id: "gen-1", model: "openai/gpt-4o", choices, ...extra })

const content = (text: string, finish_reason: string | null = null): typeof ChatCompletions.ChunkChoice.Encoded => ({
  index: 0,
  delta: { content: text },
  finish_reason
})

const chunkEvent = (
  value: ChatCompletions.Chunk,
  reported: {
    readonly providerCost?: Tokens.ProviderCostUsd
    readonly generationId?: Ids.GenerationId
    readonly servedBy?: Tokens.ServedBy
  } = {}
): ClientRequest.Event => ClientRequest.Event.cases.Chunk.make({ chunk: value, ...reported })

const decodeError = Schema.decodeSync(ChatCompletions.ErrorBody)

const failed = (code: string, message = "dummy") =>
  ClientRequest.Event.cases.Failed.make({ error: decodeError({ error: { message, type: code, code } }) })

const costApart = (
  { providerCost, response }: {
    readonly response?: Response.Response | undefined
    readonly providerCost?: number | undefined
  }
) => ({
  response: response?.usage == null ? response : { ...response, usage: Struct.omit(response.usage, ["cost"]) },
  cost: providerCost ?? response?.usage?.cost ?? undefined
})

const keepalives = stream("text with OpenRouter's keepalive and usage chunk")

describe("ObservedResponse of a stream", () => {
  it("reads the reply and usage verifiers reads, on every fixture stream, skipping keepalives and [DONE]", () => {
    for (const fixture of chatResponses.streams) {
      const observed = observe(200, "text/event-stream; charset=utf-8", fixture.events)
      expect({ name: fixture.name, ...costApart(observed) }).toEqual({ name: fixture.name, ...costApart(fixture) })
    }
  })

  it("reads a mid-stream error as the response's error, with the reply up to it", () => {
    const observed = observeEvents(200, [
      chunkEvent(chunk([content("Partial")])),
      chunkEvent(
        chunk([content("", "error")], {
          error: { message: "Provider disconnected", type: "upstream_error", code: "upstream_error" }
        })
      )
    ])

    expect(observed).toMatchObject({
      status: 200,
      response: { message: { role: "assistant", content: "Partial" }, finish_reason: null },
      error: { code: "upstream_error", message: "Provider disconnected" }
    })
  })

  it("records an event the codec couldn't read as the response's error, and reads the events around it", () => {
    const observed = observe(200, SSE, [
      data(chunk([content("Hel")])),
      "data: {\"not\": \"a chunk\"}\n\n",
      "data: {oops\n\n",
      data(chunk([content("lo", "stop")]))
    ])

    expect(observed.response?.message).toEqual({ role: "assistant", content: "Hello" })
    expect(observed.error?.code).toBe("malformed_response")
  })

  it("keeps the first error of several", () => {
    expect(observeEvents(200, [failed("first"), failed("second")]).error?.code).toBe("first")
  })

  it("keeps the partial reply of a stream the client left, with client_closed as its error", () => {
    const observed = observeEvents(200, [chunkEvent(chunk([content("Once upon")]))], "interrupted")

    expect(observed).toMatchObject({
      response: { message: { role: "assistant", content: "Once upon" } },
      error: { code: "client_closed" }
    })
  })

  it("reads a failed connection as upstream_unavailable, unless the stream had already sent an error", () => {
    const failedConnection = observeEvents(200, [chunkEvent(chunk([content("Once")]))], "failed")
    expect(failedConnection.error?.code).toBe("upstream_unavailable")

    const errored = observeEvents(
      200,
      [chunkEvent(
        chunk([content("", "error")], { error: { message: "", type: "server_error", code: "server_error" } })
      )],
      "failed"
    )

    expect(errored.error).toEqual({ code: "server_error", message: "" })
  })

  it("has no response when the stream sent no chunk", () => {
    expect(observeEvents(200, [ClientRequest.Event.cases.Keepalive.make({})]).response).toBeUndefined()
  })

  it("keeps the provider's cost, generation id and who served the call from the events that carry them", () => {
    const observed = observeEvents(200, [
      chunkEvent(chunk([content("hi")]), {
        generationId: Ids.GenerationId.make("gen-dummy"),
        servedBy: Tokens.ServedBy.make("Dummy Backend")
      }),
      chunkEvent(chunk([content("", "stop")])),
      chunkEvent(chunk([], { usage: { prompt_tokens: 1, completion_tokens: 1 } }), {
        providerCost: Tokens.ProviderCostUsd.make(0.25),
        servedBy: Tokens.ServedBy.make("Other Backend")
      })
    ])

    expect(observed).toMatchObject({ providerCost: 0.25, generationId: "gen-dummy", servedBy: "Dummy Backend" })
  })

  it("times the first event and the end from when the request was received", () => {
    expect(observe(200, SSE, keepalives.events)).toMatchObject({ firstByteMs: 10, durationMs: 100 })
    expect(observeEvents(200, []).firstByteMs).toBeUndefined()
  })

  it("times a response as taking no time when the clock stepped back while it streamed", () => {
    const fed = ObservedResponse.feed(
      ObservedResponse.start(200, receivedAt),
      ClientRequest.Event.cases.Keepalive.make({}),
      after(-5)
    )

    expect(ObservedResponse.finish(fed, "done", after(-1))).toMatchObject({ firstByteMs: 0, durationMs: 0 })
  })

  it("times the first token at the first chunk that says something, after keepalives and a role-only chunk", () => {
    const observed = observeEvents(200, [
      ClientRequest.Event.cases.Keepalive.make({}),
      chunkEvent(chunk([{ index: 0, delta: { role: "assistant", content: "" } }])),
      chunkEvent(chunk([content("Hello")])),
      chunkEvent(chunk([content(" there", "stop")]))
    ])

    expect(observed).toMatchObject({ firstByteMs: 10, firstTokenMs: 12 })
  })

  it("times the first token at a tool call's first piece, at reasoning, or at audio", () => {
    const toolCall = chunk([{
      index: 0,
      delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_1", function: { name: "lookup" } }] }
    }])

    const reasoning = chunk([{ index: 0, delta: { reasoning: "Check the " } }])
    const audio = chunk([{ index: 0, delta: { audio: { id: "audio_dummy", data: "ZHVtbXk=" } } }])
    const keepalive = ClientRequest.Event.cases.Keepalive.make({})

    expect(observeEvents(200, [chunkEvent(toolCall)]).firstTokenMs).toBe(10)
    expect(observeEvents(200, [keepalive, chunkEvent(reasoning)]).firstTokenMs).toBe(11)
    expect(observeEvents(200, [keepalive, keepalive, chunkEvent(audio)]).firstTokenMs).toBe(12)
  })

  it("has no first token when the stream generated nothing", () => {
    const observed = observeEvents(200, [
      chunkEvent(chunk([{ index: 0, delta: { role: "assistant", content: "" } }])),
      chunkEvent(chunk([], { usage: { prompt_tokens: 1, completion_tokens: 0 } }))
    ])

    expect(observed.firstByteMs).toBe(10)
    expect(observed.firstTokenMs).toBeUndefined()
  })
})

describe("ObservedResponse of a whole body", () => {
  it("reads the reply and usage verifiers reads, on every fixture completion", () => {
    for (const fixture of chatResponses.completions) {
      const observed = observe(200, JSON_TYPE, [
        Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))(fixture.completion)
      ])

      expect({ name: fixture.name, ...costApart(observed) }).toEqual({ name: fixture.name, ...costApart(fixture) })
    }
  })

  it("reads a failure as the provider's error", () => {
    expect(observeEvents(400, [failed("invalid_model", "fake/x is not a valid model ID")]).error).toEqual({
      code: "invalid_model",
      message: "fake/x is not a valid model ID"
    })
  })

  it("records a provider's error code too long to record as the status", () => {
    const longCode = "c".repeat(ObservedResponse.ERROR_CODE_MAX_LENGTH + 1)
    const fits = "c".repeat(ObservedResponse.ERROR_CODE_MAX_LENGTH)
    expect(observeEvents(429, [failed(longCode)]).error?.code).toBe("429")
    expect(observeEvents(429, [failed(fits)]).error?.code).toBe(fits)
    expect(observeEvents(429, [failed("")]).error?.code).toBe("429")
  })

  it("records a whole completion with no choice to read as malformed", () => {
    const empty = ClientRequest.Event.cases.Whole.make({
      completion: Schema.decodeSync(ChatCompletions.Completion)({ id: "gen-1", model: "openai/gpt-4o", choices: [] })
    })

    expect(observeEvents(200, [empty]).error?.code).toBe("malformed_response")
  })

  it("has no first token, its reply arriving whole", () => {
    const [fixture] = chatResponses.completions

    const observed = observe(200, JSON_TYPE, [
      Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))(fixture!.completion)
    ])

    expect(observed.response).toBeDefined()
    expect(observed.firstTokenMs).toBeUndefined()
  })

  it("reads a body cut short by the client as client_closed", () => {
    expect(observeEvents(200, [], "interrupted").error?.code).toBe("client_closed")
  })

  it("survives structuredClone, as data crossing waitUntil does", () => {
    const observed = observe(200, SSE, keepalives.events)
    expect(Schema.decodeSync(ObservedResponse.ObservedResponse)(structuredClone(observed))).toEqual(observed)
  })
})

const answered = ({ message }: (typeof anthropicResponses.messages)[number]) => {
  const { cost, ...usage } = message.usage

  return ClientRequest.Event.cases.Message.make({
    message: { ...message, usage },
    providerCost: cost == null ? undefined : Tokens.ProviderCostUsd.make(cost),
    generationId: Ids.GenerationId.make(message.id)
  })
}

describe("ObservedResponse of a whole Messages answer", () => {
  it("reads the reply and usage verifiers reads, on every fixture answer", () => {
    for (const fixture of anthropicResponses.messages) {
      const observed = observeEvents(200, [answered(fixture)])

      expect({ name: fixture.name, ...costApart(observed) }).toEqual({ name: fixture.name, ...costApart(fixture) })
    }
  })

  it("counts its tokens as Anthropic reports them, input apart from cache reads and writes", () => {
    const [, cached] = anthropicResponses.messages
    const observed = observeEvents(200, [ClientRequest.Event.cases.Keepalive.make({}), answered(cached!)])

    expect(observed.tokens).toEqual({ input: 147, output: 69, cacheRead: 120, cacheWrite: 6_307, cacheWriteHour: 0 })
    expect(observed).toMatchObject({ providerCost: 0.0167515, generationId: "msg_01dummy", firstByteMs: 10 })
    expect(observed.error).toBeUndefined()
  })

  it("keeps the backend that served it", () => {
    const [answer] = anthropicResponses.messages
    const observed = observeEvents(200, [{ ...answered(answer!), servedBy: Tokens.ServedBy.make("Dummy Backend") }])

    expect(observed.servedBy).toBe("Dummy Backend")
  })
})

describe("ObservedResponse of a streamed Messages answer", () => {
  it("reads the reply and usage verifiers reads, on every fixture stream", () => {
    for (const { events, name, response } of anthropicResponses.streams) {
      const observed = observe(200, SSE, events)

      expect({ name, ...costApart(observed) }).toEqual({ name, ...costApart({ response }) })
    }
  })

  it("gives the same tokens, reply and cost as the whole answer it streams", () => {
    const [streamed] = anthropicResponses.streams
    const [, whole] = anthropicResponses.messages
    const observed = observe(200, SSE, streamed!.events)
    const wholeObserved = observeEvents(200, [answered(whole!)])

    expect(observed.tokens).toEqual({ input: 147, output: 69, cacheRead: 120, cacheWrite: 6_307, cacheWriteHour: 0 })
    expect(Struct.pick(observed, ["tokens", "response", "providerCost"])).toEqual(
      Struct.pick(wholeObserved, ["tokens", "response", "providerCost"])
    )
    expect(observed.error).toBeUndefined()
  })

  it("times the first token at the first block delta, or a block's start that holds output, as Chat's stream of it would", () => {
    const [thinking, redacted] = anthropicResponses.streams
    const [start, ...rest] = thinking!.events
    const ping = "event: ping\ndata: {\"type\":\"ping\"}\n\n"

    const emptyToolUse = anthropicResponses.streams.find(({ events }) =>
      !events.some((event) => event.startsWith("event: content_block_delta"))
    )

    expect(observe(200, SSE, [start!, ping, ...rest])).toMatchObject({ firstByteMs: 10, firstTokenMs: 13 })
    expect(observe(200, SSE, redacted!.events).firstTokenMs).toBe(11)
    expect(observe(200, SSE, emptyToolUse!.events).firstTokenMs).toBe(11)
  })

  it("keeps the backend that served it, which only its message_start names", () => {
    const [streamed] = anthropicResponses.streams

    const events = eventsOf(200, SSE, streamed!.events).map((event) =>
      ClientRequest.Event.guards.MessageEvent(event) && event.event.type === "message_start"
        ? { ...event, servedBy: Tokens.ServedBy.make("Dummy Backend") }
        : event
    )

    expect(observeEvents(200, events).servedBy).toBe("Dummy Backend")
  })

  it("keeps what a stream cut short said, and the error a stream ended with", () => {
    const [streamed] = anthropicResponses.streams
    const events = streamed!.events
    const cut = observe(200, SSE, events.slice(0, 3), "interrupted")

    expect(cut.response?.message).toEqual({
      role: "assistant",
      reasoning_content: "Check the ",
      provider_state: [{ type: "thinking", thinking: "Check the ", signature: "" }]
    })
    expect(cut.tokens).toMatchObject({ input: 147, output: 10 })
    expect(cut.error?.code).toBe("client_closed")

    const overloaded = "event: error\ndata: " +
      JSON.stringify({
        type: "error",
        error: { type: "overloaded_error", message: "Overloaded", code: "dummy_overloaded" },
        request_id: "dummy-call"
      }) +
      "\n\n"

    expect(observe(200, SSE, [...events.slice(0, 4), overloaded]).error).toEqual({
      code: "dummy_overloaded",
      message: "Overloaded"
    })
  })
})

describe("ObservedResponse's tokens", () => {
  const usage = {
    prompt_tokens: 100,
    completion_tokens: 7,
    prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 30, cache_write_hour_tokens: 10 }
  }

  const counted = {
    input: Tokens.TokenCount.make(10),
    output: Tokens.TokenCount.make(7),
    cacheRead: Tokens.TokenCount.make(60),
    cacheWrite: Tokens.TokenCount.make(30),
    cacheWriteHour: Tokens.TokenCount.make(10),
    prompt: Tokens.TokenCount.make(100)
  }

  it("are read from the usage the response reports, with cache writes counted apart, streamed or not", () => {
    const streamed = observe(200, SSE, [data(chunk([content("hi", "stop")])), data(chunk([], { usage }))])
    expect(streamed.tokens).toEqual(counted)
    expect(streamed.response?.usage).toMatchObject({ prompt_tokens: 40, cached_input_tokens: 60 })

    const completion = {
      id: "gen-1",
      model: "openai/gpt-4o",
      choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      usage
    }

    expect(observe(200, JSON_TYPE, [JSON.stringify(completion)]).tokens).toEqual(counted)
  })

  it("are absent when the usage never arrived", () => {
    expect(observe(200, SSE, [data(chunk([content("hi")]))], "interrupted").tokens).toBeUndefined()
    expect(observeEvents(200, [], "interrupted").tokens).toBeUndefined()
  })
})

describe("ObservedResponse.served", () => {
  it("is an answer with a success status that nothing failed", () => {
    expect(ObservedResponse.served(observeEvents(200, [chunkEvent(chunk([content("Hi", "stop")]))]))).toBe(true)
    expect(ObservedResponse.served(observeEvents(429, [failed("rate_limited")]))).toBe(false)
  })

  it("isn't a success that ended with an error: the provider's, or a stream cut short", () => {
    expect(ObservedResponse.served(observeEvents(200, [chunkEvent(chunk([content("Hi")])), failed("overloaded")])))
      .toBe(false)
    expect(ObservedResponse.served(observeEvents(200, [chunkEvent(chunk([content("Once")]))], "failed"))).toBe(false)
  })
})

describe("ObservedResponse.checked", () => {
  const output = Settings.Output.cases.Json.make({
    schema: Settings.JsonSchema.make({
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
      additionalProperties: false
    }),
    strict: true
  })

  const asked = AnswerCheck.asked([], Option.some({ output }))

  it("holds what the check found of an answer served whole", () => {
    const said = ObservedResponse.checked(observeEvents(200, [chunkEvent(chunk([content("Paris", "stop")]))]), asked)

    expect(said.checked?.violations).toEqual([
      AnswerCheck.Violation.cases.NotJson.make({ constraint: AnswerCheck.Constraint.cases.Output.make({}) })
    ])

    const fits = ObservedResponse.checked(
      observeEvents(200, [chunkEvent(chunk([content(JSON.stringify({ city: "Paris" }), "stop")]))]),
      asked
    )

    expect(fits.checked).toEqual({ violations: [], unchecked: [], held: 1 })
  })

  it("checks no answer its provider didn't finish: one that failed, was cut short, ran out of tokens, or was ended another way", () => {
    const unfinished = [
      observeEvents(200, [chunkEvent(chunk([content("Pa")])), failed("overloaded")]),
      observeEvents(200, [chunkEvent(chunk([content("Pa")]))], "interrupted"),
      observeEvents(200, [chunkEvent(chunk([content("Pa", "length")]))]),
      observeEvents(200, [chunkEvent(chunk([content("Pa", "content_filter")]))])
    ]

    expect(unfinished.map((observed) => ObservedResponse.checked(observed, asked).checked)).toEqual(
      unfinished.map(() => undefined)
    )
  })
})

const chatOf = (body: Readonly<Record<string, Schema.Json>>) =>
  ClientRequest.ClientRequest.cases.ChatCompletions.make({
    chat: Schema.decodeSync(ChatCompletions.Request)({
      model: "dummy/model",
      messages: [{ role: "user", content: "Where?" }],
      ...body
    })
  })

const messagesOf = (body: Readonly<Record<string, Schema.Json>>) =>
  ClientRequest.ClientRequest.cases.Messages.make({
    messages: Schema.decodeSync(Messages.Request)({
      model: "dummy/model",
      max_tokens: 100,
      messages: [{ role: "user", content: "Where?" }],
      ...body
    }),
    version: Messages.DEFAULT_VERSION
  })

describe("ObservedResponse.askedBy", () => {
  const schema = { type: "object", properties: { city: { type: "string" } }, required: ["city"] }

  const weather = {
    type: "function",
    function: { name: "get_weather", parameters: schema, strict: true }
  }

  it("reads a strict JSON output and a forced tool choice from a client's request, in either format", () => {
    const chat = ObservedResponse.askedBy(
      chatOf({
        response_format: { type: "json_schema", json_schema: { name: "place", schema, strict: true } },
        tool_choice: { type: "function", function: { name: "get_weather" } }
      }),
      Option.some([])
    )

    const messages = ObservedResponse.askedBy(
      messagesOf({ output_config: { format: { type: "json_schema", schema } }, tool_choice: { type: "any" } }),
      Option.some([])
    )

    expect([chat.output, chat.forced]).toEqual([
      schema,
      Settings.ToolMode.cases.Tool.make({ name: Tool.Name.make("get_weather") })
    ])
    expect([messages.output, messages.forced]).toEqual([schema, Settings.ToolMode.cases.Required.make({})])
  })

  it("reads the functions a request offers strictly from the request itself when verifiers couldn't read its tools", () => {
    const loose = { type: "function", function: { name: "get_time", parameters: schema } }
    const chat = ObservedResponse.askedBy(chatOf({ tools: [weather, loose] }), Option.none())

    const messages = ObservedResponse.askedBy(
      messagesOf({
        tools: [
          { name: "get_weather", input_schema: schema, strict: true },
          { name: "get_time", input_schema: schema },
          { type: "dummy_server_tool_20250101", name: "dummy_server", strict: true }
        ]
      }),
      Option.none()
    )

    expect([...chat.tools]).toEqual([["get_weather", schema]])
    expect([...messages.tools]).toEqual([["get_weather", schema]])
  })
})

describe("ObservedResponse's busy mark", () => {
  const markedChunk = ClientRequest.Event.cases.Chunk.make({
    chunk: chunk([content("", "error")], { error: { message: "dummy", type: "dummy", code: "dummy_busy" } }),
    busy: { retryAfter: Time.Seconds.make(7) }
  })

  it("is the first busy mark the stream's events carried, a chunk's or a failure's", () => {
    expect(observeEvents(200, [chunkEvent(chunk([content("Hi")])), markedChunk, { ...failed("later"), busy: {} }]).busy)
      .toEqual({ retryAfter: 7 })
    expect(observeEvents(200, [failed("first"), { ...failed("busy"), busy: {} }, markedChunk]).busy).toEqual({})
  })

  it("is absent when no event carried one", () => {
    expect(observeEvents(200, [chunkEvent(chunk([content("Hi")])), failed("overloaded")]).busy).toBeUndefined()
  })
})

describe("ObservedResponse.answered", () => {
  it("is what the client saw of an answer Gateway gave itself: its status and error, the whole of it at once", () => {
    const error: ChatCompletions.ErrorResponse = {
      status: 418,
      body: decodeError({ error: { message: "dummy message", type: "dummy_type", code: "dummy_code" } })
    }

    expect(ObservedResponse.answered(error, receivedAt, after(7))).toEqual({
      status: 418,
      firstByteMs: 7,
      durationMs: 7,
      error: { code: "dummy_code", message: "dummy message" }
    })
    expect(ObservedResponse.answered(error, receivedAt, after(-3))).toMatchObject({ firstByteMs: 0, durationMs: 0 })
  })
})

describe("ObservedResponse.endOf", () => {
  const unavailable = new ClientRequest.ProduceError({
    model: Ids.ModelId.make("dummy/model"),
    reason: "Unavailable",
    cause: "dummy"
  })

  it("reads a body that ran to its end as done", () => {
    expect(ObservedResponse.endOf(Exit.succeed(undefined))).toBe("done")
  })

  it("reads the provider's failure, or a defect, as failed", () => {
    expect(ObservedResponse.endOf(Exit.fail(unavailable))).toBe("failed")
    expect(ObservedResponse.endOf(Exit.die("dummy defect"))).toBe("failed")
  })

  it("reads an interrupted body as interrupted, even when the provider failed beside it", () => {
    expect(ObservedResponse.endOf(Exit.interrupt())).toBe("interrupted")
    expect(ObservedResponse.endOf(Exit.failCause(Cause.combine(Cause.fail(unavailable), Cause.interrupt())))).toBe(
      "interrupted"
    )
  })
})

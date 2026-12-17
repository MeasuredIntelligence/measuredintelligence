import { describe, expect, it } from "@effect/vitest"
import { ChatCompletions, ClientRequest, EventStream, Ids, Messages, Tokens } from "@measuredintelligence/evals-core"
import { Effect, Match, Option, Predicate, Result, Schema, Stream } from "effect"

const getOrder = {
  type: "function",
  function: {
    name: "get_order",
    description: "Look up an order by id.",
    parameters: { type: "object", properties: { order_id: { type: "integer" } }, required: ["order_id"] },
    strict: true
  }
}

const getShipment = {
  type: "function",
  function: { name: "get_shipment", parameters: { type: "object", properties: { order_id: { type: "integer" } } } }
}

const request = {
  model: "ambral/auto:support-triage",
  messages: [
    { role: "system", content: "You are a support agent." },
    {
      role: "user",
      content: [
        { type: "text", text: "Where's order 123?", cache_control: { type: "ephemeral" } },
        { type: "image_url", image_url: { url: "https://example.com/receipt.png", detail: "low" } }
      ]
    },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "get_order", arguments: "{\"order_id\": 123}" } },
        { id: "call_2", type: "function", function: { name: "get_shipment", arguments: "{\"order_id\":123}" } }
      ]
    },
    { role: "tool", tool_call_id: "call_1", content: "{\"status\":\"shipped\"}" },
    { role: "tool", tool_call_id: "call_2", content: "{\"carrier\":\"UPS\"}" }
  ],
  tools: [getOrder, getShipment],
  tool_choice: "auto",
  parallel_tool_calls: true,
  stream: true,
  stream_options: { include_usage: true },
  temperature: 0.2,
  max_completion_tokens: 512,
  session_id: "sess_7f3a9c21",
  provider: { order: ["anthropic", "amazon-bedrock"], allow_fallbacks: false },
  reasoning: { effort: "low" },
  usage: { include: true }
}

const completion = {
  id: "gen-1760000000-abc",
  object: "chat.completion",
  created: 1_760_000_000,
  model: "anthropic/claude-haiku-4.5",
  provider: "Anthropic",
  choices: [{
    index: 0,
    logprobs: null,
    finish_reason: "tool_calls",
    native_finish_reason: "tool_use",
    message: {
      role: "assistant",
      content: "Checking both.",
      refusal: null,
      reasoning: "Need the order and its shipment.",
      reasoning_details: [{ type: "reasoning.text", text: "Need the order and its shipment.", signature: "sig" }],
      tool_calls: [
        { id: "call_3", type: "function", index: 0, function: { name: "get_order", arguments: "{\"order_id\":7}" } },
        { id: "call_4", type: "function", index: 1, function: { name: "get_shipment", arguments: "{\"order_id\":7}" } }
      ]
    }
  }],
  usage: {
    prompt_tokens: 812,
    completion_tokens: 64,
    total_tokens: 876,
    prompt_tokens_details: { cached_tokens: 512, cache_write_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 12 },
    cost: 0.00123,
    is_byok: false
  },
  system_fingerprint: null
}

const toolCallChunk = {
  id: "gen-1760000000-abc",
  object: "chat.completion.chunk",
  created: 1_760_000_000,
  model: "anthropic/claude-haiku-4.5",
  provider: "Anthropic",
  choices: [{
    index: 0,
    delta: {
      role: "assistant",
      content: null,
      tool_calls: [{ index: 1, id: "call_4", type: "function", function: { name: "get_shipment", arguments: "" } }]
    },
    finish_reason: null,
    native_finish_reason: null,
    logprobs: null
  }]
}

const usageChunk = {
  id: "gen-1760000000-abc",
  object: "chat.completion.chunk",
  created: 1_760_000_000,
  model: "anthropic/claude-haiku-4.5",
  choices: [],
  usage: { prompt_tokens: 812, completion_tokens: 64, total_tokens: 876, cost: 0.00123 }
}

const roundTrips = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: Schema.Json): S["Type"] => {
  const decoded = Schema.decodeSync(schema)(value)
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value)
  expect(Schema.decodeUnknownSync(schema)(structuredClone(decoded))).toEqual(decoded)

  return decoded
}

describe("ChatCompletions.Request", () => {
  it("decodes tools and parallel tool calls, and keeps every vendor extra", () => {
    const decoded = roundTrips(ChatCompletions.Request, request)
    expect(decoded.model).toBe("ambral/auto:support-triage")
    expect(decoded.stream).toBe(true)
    expect(decoded.tools?.map((tool) => tool.function?.name)).toEqual(["get_order", "get_shipment"])
    expect(decoded.messages[2]?.tool_calls?.map((call) => call.id)).toEqual(["call_1", "call_2"])
    expect(decoded["provider"]).toEqual(request.provider)
    // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: OpenRouter's session field
    expect(decoded["session_id"]).toBe("sess_7f3a9c21")
  })

  it("doesn't narrow roles, content parts, or tool types to what verifiers mirrors", () => {
    roundTrips(ChatCompletions.Request, {
      model: "openai/gpt-5",
      messages: [
        { role: "developer", content: "Be brief." },
        { role: "user", content: [{ type: "input_audio", input_audio: { data: "UklGR", format: "wav" } }] }
      ],
      tools: [{ type: "custom", custom: { name: "apply_patch" } }]
    })
  })

  it("rejects a body without a model or messages", () => {
    const decode = Schema.decodeUnknownSync(ChatCompletions.Request)
    expect(() => decode({ messages: [] })).toThrow()
    expect(() => decode({ model: "openai/gpt-4o" })).toThrow()
    expect(() => decode({ model: "openai/gpt-4o", messages: [{ content: "no role" }] })).toThrow()
  })

  it("rejects an empty model, and one longer than the maximum", () => {
    const decode = Schema.decodeUnknownSync(ChatCompletions.Request)
    expect(() => decode({ model: "", messages: [] })).toThrow()
    expect(() => decode({ model: "m".repeat(Ids.MODEL_MAX_LENGTH), messages: [] })).not.toThrow()
    expect(() => decode({ model: "m".repeat(Ids.MODEL_MAX_LENGTH + 1), messages: [] })).toThrow()
  })
})

const isJsonObject = (value: Schema.Json): value is { readonly [key: string]: Schema.Json } =>
  Predicate.isObject(value) && !Array.isArray(value)

const withoutVendorKeys = (value: Schema.Json): Schema.Json => {
  if (Array.isArray(value)) return value.map(withoutVendorKeys)

  if (!isJsonObject(value)) return value

  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      ["provider", "native_finish_reason", "is_byok"].includes(key) ? [] : [[key, withoutVendorKeys(item)]]
    )
  )
}

const decodesToAmbral = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: Schema.Json): S["Type"] => {
  const decoded = Schema.decodeSync(schema)(value)
  expect(Schema.encodeSync(schema)(decoded)).toEqual(withoutVendorKeys(value))
  expect(Schema.decodeUnknownSync(schema)(structuredClone(decoded))).toEqual(decoded)

  return decoded
}

const requestWith = (fields: Record<string, Schema.Json>) =>
  Schema.decodeSync(ChatCompletions.Request)({ model: "dummy/model", messages: [], ...fields })

describe("ChatCompletions.uncovered", () => {
  it("names each key the provider bills beyond text tokens, and a setting only at a value it bills more for", () => {
    expect(ChatCompletions.uncovered(requestWith({
      audio: { voice: "alloy", format: "wav" },
      modalities: ["text", "audio"],
      web_search_options: {},
      service_tier: "priority"
    }))).toEqual(["audio", "modalities: [\"text\",\"audio\"]", "service_tier: \"priority\"", "web_search_options"])
  })

  it("names nothing a request sets to its default, leaves out, or pays for in tokens", () => {
    for (
      const fields of [
        { service_tier: "auto", modalities: ["text"] },
        { service_tier: "default" },
        { audio: null, web_search_options: null, service_tier: null, modalities: null },
        { n: 3, prediction: { type: "content", content: "dummy" }, logprobs: true, metadata: { dummy: "x" } }
      ]
    ) expect(ChatCompletions.uncovered(requestWith(fields)), JSON.stringify(fields)).toEqual([])
  })

  it("names each tool the provider runs by its type, and none the client runs", () => {
    expect(ChatCompletions.uncovered(requestWith({
      tools: [
        getOrder,
        { type: "custom", custom: { name: "dummy_custom" } },
        { type: "web_search_20250305" },
        { type: "openrouter:web_search" },
        { type: "openrouter:datetime" }
      ]
    }))).toEqual(["web_search_20250305", "openrouter:web_search", "openrouter:datetime"])
  })

  it("names each kind of content part other than text and images once", () => {
    const audio = { type: "input_audio", input_audio: { data: "AAAA", format: "wav" } }
    const file = { type: "file", file: { file_id: "dummy-file" } }
    const video = { type: "dummy_video", dummy_video: { url: "https://example.com/a.mp4" } }

    expect(ChatCompletions.uncovered(requestWith({
      messages: [
        { role: "system", content: "dummy" },
        { role: "user", content: [{ type: "text", text: "dummy" }, audio] },
        { role: "assistant", content: null },
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }, file, audio, video]
        }
      ]
    }))).toEqual(["input_audio", "file", "dummy_video"])
  })
})

describe("ChatCompletions.Completion", () => {
  it("decodes a response with parallel tool calls, reasoning, and its usage, and encodes only the keys it names", () => {
    const decoded = decodesToAmbral(ChatCompletions.Completion, completion)
    const choice = decoded.choices[0]
    expect(choice?.finish_reason).toBe("tool_calls")
    expect(choice?.message.tool_calls?.map((call) => call.function?.name)).toEqual(["get_order", "get_shipment"])
    expect(choice?.message.reasoning_details).toEqual(completion.choices[0]?.message.reasoning_details)
    expect(decoded.usage?.prompt_tokens_details?.cached_tokens).toBe(512)
    expect(decoded.usage?.cost).toBe(0.00123)
  })
})

describe("ChatCompletions.Chunk", () => {
  it("decodes a streamed tool call's piece and the usage-only last chunk, and encodes only the keys it names", () => {
    const piece = decodesToAmbral(ChatCompletions.Chunk, toolCallChunk)
    expect(piece.choices[0]?.delta.tool_calls?.[0]).toMatchObject({ index: 1, id: "call_4" })
    const last = decodesToAmbral(ChatCompletions.Chunk, usageChunk)
    expect(last.choices).toEqual([])
    expect(last.usage?.completion_tokens).toBe(64)
  })
})

const decodeChunk = Schema.decodeSync(ChatCompletions.Chunk)

const events: ReadonlyArray<ClientRequest.Event> = [
  ClientRequest.Event.cases.Keepalive.make({}),
  ClientRequest.Event.cases.Chunk.make({
    chunk: decodeChunk(toolCallChunk),
    providerCost: Tokens.ProviderCostUsd.make(1)
  }),
  ClientRequest.Event.cases.Chunk.make({ chunk: decodeChunk(usageChunk) })
]

const read = (bytes: ReadonlyArray<Uint8Array>) =>
  Effect.runSync(Stream.runCollect(EventStream.split(Stream.fromIterable(bytes)))).map((event) =>
    Match.valueTags(event, { Data: ({ data }) => data, Comment: () => ":" })
  )

describe("ChatCompletions.encodeEvents", () => {
  it("writes a Messages answer, which no upstream answers Chat Completions with, as the answer that couldn't be read", () => {
    const answered = ClientRequest.Event.cases.Message.make({
      message: Schema.decodeSync(Messages.Message)({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "dummy/model",
        content: [],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 }
      })
    })

    const decodeError = Schema.decodeUnknownSync(Schema.fromJsonString(ChatCompletions.ErrorBody))
    const whole = new TextDecoder().decode(ChatCompletions.encodeEvent(answered, "Whole"))
    const streamed = new TextDecoder().decode(ChatCompletions.encodeEvent(answered, "Stream"))

    expect(decodeError(whole).error.code).toBe("malformed_response")
    expect(decodeError(streamed.replace(/^data: /, "")).error.code).toBe("malformed_response")
  })

  it("writes a stream's events as server-sent events that decode back to the same chunks, then [DONE]", () => {
    const written = Effect.runSync(
      Stream.runCollect(ChatCompletions.encodeEvents("Stream")(Stream.fromIterable(events)))
    )

    const [keepalive, ...data] = read(written)
    expect(keepalive).toBe(":")
    expect(data.at(-1)).toBe("[DONE]")

    expect(data.slice(0, -1).map((text) => Option.getOrThrow(ChatCompletions.decodeChunk(text)))).toEqual(
      events.flatMap((event) => ClientRequest.Event.guards.Chunk(event) ? [event.chunk] : [])
    )
  })

  it("writes a failure as an event of a stream, and as the body otherwise", () => {
    const failure = ClientRequest.Event.cases.Failed.make({ error: ChatCompletions.malformedResponse })

    const text = (framing: ChatCompletions.Framing) =>
      new TextDecoder().decode(ChatCompletions.encodeEvent(failure, framing))

    expect(text("Stream")).toBe(`data: ${JSON.stringify(ChatCompletions.malformedResponse)}\n\n`)
    expect(JSON.parse(text("Whole"))).toEqual(ChatCompletions.malformedResponse)
  })

  it("writes a whole completion as the body, with no [DONE]", () => {
    const whole = ClientRequest.Event.cases.Whole.make({
      completion: Schema.decodeSync(ChatCompletions.Completion)(completion)
    })

    const written = Effect.runSync(Stream.runCollect(ChatCompletions.encodeEvents("Whole")(Stream.make(whole))))

    expect(written.map((bytes) => JSON.parse(new TextDecoder().decode(bytes)))).toEqual([withoutVendorKeys(completion)])
  })

  it("writes a keepalive before a whole body as a newline, so the body stays one JSON value", () => {
    const whole = ClientRequest.Event.cases.Whole.make({
      completion: Schema.decodeSync(ChatCompletions.Completion)(completion)
    })

    const written = Effect.runSync(
      Stream.runCollect(ChatCompletions.encodeEvents("Whole")(Stream.make(events[0]!, events[0]!, whole)))
    )

    const body = written.map((bytes) => new TextDecoder().decode(bytes)).join("")
    expect(body.startsWith("\n\n{")).toBe(true)
    expect(JSON.parse(body)).toEqual(withoutVendorKeys(completion))
  })

  it("ends a stream that fails without [DONE]", () => {
    const failing = Stream.make(events[1]!).pipe(Stream.concat(Stream.fail("dummy")))
    const written: Array<Uint8Array> = []

    Effect.runSyncExit(
      Stream.runForEach(
        ChatCompletions.encodeEvents("Stream")(failing),
        (bytes) => Effect.sync(() => written.push(bytes))
      )
    )

    expect(read(written)).toHaveLength(1)
  })
})

describe("ChatCompletions codecs", () => {
  it.effect("decode a request's JSON text and encode it back to the same JSON", () =>
    Effect.gen(function*() {
      const decoded = Result.getOrThrow(ChatCompletions.decodeRequest(JSON.stringify(request)))
      expect(JSON.parse(yield* Schema.encodeEffect(Schema.fromJsonString(ChatCompletions.Request))(decoded))).toEqual(
        request
      )
    }))

  it("decode a response body and a server-sent event's data", () => {
    expect(Option.getOrThrow(ChatCompletions.decodeCompletion(JSON.stringify(completion))).id).toBe(completion.id)
    expect(Option.getOrThrow(ChatCompletions.decodeChunk(JSON.stringify(usageChunk))).usage?.cost).toBe(0.00123)
  })

  it("fail with a SchemaError on text that isn't JSON or isn't a request", () => {
    for (const body of ["{", "[]", JSON.stringify({ model: "openai/gpt-4o" })]) {
      const decoded = ChatCompletions.decodeRequest(body)
      expect(Result.isFailure(decoded) && decoded.failure._tag).toBe("SchemaError")
    }
  })
})

describe("ChatCompletions.ModelList", () => {
  it("round-trips OpenAI's /v1/models shape", () => {
    const list = roundTrips(ChatCompletions.ModelList, {
      object: "list",
      data: [{ id: "example/model", object: "model", created: 1_767_225_600, owned_by: "example" }]
    })

    expect(list.data.map((model) => model.id)).toEqual(["example/model"])
  })

  it("rejects a model without one of OpenAI's four required fields", () => {
    const decode = Schema.decodeUnknownSync(ChatCompletions.ModelList)
    expect(() => decode({ object: "list", data: [{ id: "example/model", object: "model", created: 0 }] })).toThrow()
  })
})

describe("ChatCompletions.invalidRequest", () => {
  it("is a 400 invalid_request_error in the error envelope, with the message given", () => {
    const answer = ChatCompletions.invalidRequest("messages is missing")
    expect(answer.status).toBe(400)
    expect(Schema.encodeSync(ChatCompletions.ErrorBody)(answer.body)).toEqual({
      error: { message: "messages is missing", type: "invalid_request_error", code: "invalid_request" }
    })
  })
})

describe("ChatCompletions.upstreamUnavailable", () => {
  it("is a 502 server_error in the error envelope", () => {
    expect(ChatCompletions.upstreamUnavailable.status).toBe(502)
    expect(Schema.encodeSync(ChatCompletions.ErrorBody)(ChatCompletions.upstreamUnavailable.body)).toEqual({
      error: { message: expect.any(String), type: "server_error", code: "upstream_unavailable" }
    })
  })
})

describe("ClientRequest.contextExceeded, as a Chat Completions client gets it", () => {
  const written = (exceeded: ChatCompletions.ContextExceeded, framing: ChatCompletions.Framing) =>
    JSON.parse(
      new TextDecoder().decode(ChatCompletions.encodeEvent(ClientRequest.contextExceeded(exceeded), framing)).replace(
        /^data: /,
        ""
      )
    )

  const tokens = Tokens.TokenCount.make

  it("is an invalid_request_error coded context_length_exceeded on messages, in OpenAI's words, streamed or whole", () => {
    for (const framing of ["Stream", "Whole"] as const) {
      expect(written({ tokens: tokens(920_000), window: tokens(400_000) }, framing)).toEqual({
        error: {
          message:
            "This model's maximum context length is 400000 tokens. However, your messages resulted in 920000 tokens. Please reduce the length of the messages.",
          type: "invalid_request_error",
          param: "messages",
          code: "context_length_exceeded"
        }
      })
    }
  })

  it("says only what the provider said of the request", () => {
    expect(written({ window: tokens(128_000) }, "Whole").error.message).toBe(
      "This model's maximum context length is 128000 tokens. Please reduce the length of the messages."
    )
    expect(written({}, "Whole").error.message).toBe(
      "Your messages exceed this model's context window. Please reduce the length of the messages."
    )
  })
})

describe("ChatCompletions.decodeArguments", () => {
  it("decodes JSON arguments, treats empty arguments as an empty object, and fails on text that isn't JSON", () => {
    expect(ChatCompletions.decodeArguments(ChatCompletions.Arguments.make("{\"order_id\":123}"))).toEqual(
      Result.succeed({ order_id: 123 })
    )
    expect(ChatCompletions.decodeArguments(ChatCompletions.Arguments.make(""))).toEqual(Result.succeed({}))
    expect(Result.isFailure(ChatCompletions.decodeArguments(ChatCompletions.Arguments.make("{")))).toBe(true)
  })
})

import { describe, expect, it } from "@effect/vitest"
import {
  Anthropic,
  ChatCompletions,
  ClientRequest,
  EventStream,
  Messages,
  Tokens
} from "@measuredintelligence/evals-core"
import { anthropicResponses } from "@measuredintelligence/evals-core/fixtures/verifiers/anthropic"
import { Effect, Option, Predicate, Result, Schema, Stream } from "effect"

const id = Tokens.CallId.make("dummy-call")

const answer = {
  id: "msg_01dummy",
  type: "message",
  role: "assistant",
  container: null,
  content: [
    { type: "thinking", thinking: "Check first.", signature: "c2ln" },
    { type: "text", text: "Checking.", citations: [] },
    { type: "tool_use", id: "toolu_1", caller: { type: "direct" }, name: "get_weather", input: { city: "Paris" } },
    { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "weather" } }
  ],
  model: "anthropic/claude-sonnet-5.5",
  stop_reason: "tool_use",
  stop_details: null,
  stop_sequence: null,
  usage: {
    input_tokens: 147,
    output_tokens: 69,
    cache_creation_input_tokens: 6_307,
    cache_read_input_tokens: 120,
    cache_creation: { ephemeral_5m_input_tokens: 6_307, ephemeral_1h_input_tokens: 0 },
    service_tier: "standard"
  },
  provider: "Anthropic"
}

const decodeMessage = Schema.decodeUnknownSync(Messages.Message)

const message = (): Messages.Message => decodeMessage(answer)

const decoder = new TextDecoder()

const encoded = (event: ClientRequest.Event, framing: ChatCompletions.Framing) =>
  decoder.decode(Messages.encodeEvent(event, framing, id))

const failed = (type: string) =>
  ClientRequest.Event.cases.Failed.make({
    error: {
      error: {
        message: "dummy",
        type: ChatCompletions.ErrorType.make(type),
        code: ChatCompletions.ErrorCode.make("dummy_code")
      }
    }
  })

describe("Messages.Request", () => {
  it("keeps every key it doesn't name, at the top, in a turn and in a block, and encodes back as it came", () => {
    const body = {
      model: "anthropic/claude-sonnet-5.5",
      max_tokens: 1_024,
      system: [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral", ttl: "1h" } }],
      messages: [
        { role: "user", content: [{ type: "text", text: "hi", dummy_block_key: 1 }], dummy_turn_key: true },
        { role: "assistant", content: [{ type: "redacted_thinking", data: "ZW5j" }] }
      ],
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }],
      thinking: { type: "adaptive" },
      dummy_vendor_key: { nested: [1, 2] }
    }

    const request = Result.getOrThrow(Messages.decodeRequest(JSON.stringify(body)))
    expect(JSON.parse(Schema.encodeSync(Schema.fromJsonString(Messages.Request))(request))).toEqual(body)
  })

  it("takes a system turn mid-conversation, as Claude Code sends its hooks' output", () => {
    const body = {
      model: "dummy/model",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }, { role: "system", content: [{ type: "text", text: "dummy" }] }]
    }

    expect(Result.isSuccess(Messages.decodeRequest(JSON.stringify(body)))).toBe(true)
  })

  it("is refused without a model, max_tokens or messages", () => {
    const valid = { model: "dummy/model", max_tokens: 1, messages: [{ role: "user", content: "hi" }] }

    for (
      const body of [
        { ...valid, model: undefined },
        { ...valid, max_tokens: undefined },
        { ...valid, messages: undefined }
      ]
    ) {
      expect(Result.isFailure(Messages.decodeRequest(JSON.stringify(body))), JSON.stringify(body)).toBe(true)
    }
  })
})

const requestWith = (fields: Record<string, Schema.Json>) =>
  Schema.decodeSync(Messages.Request)({ model: "dummy/model", max_tokens: 16, messages: [], ...fields })

describe("Messages.uncovered", () => {
  it("names each tool the provider runs, a tool search among them, and none the client runs", () => {
    expect(Messages.uncovered(requestWith({
      tools: [
        { name: "get_weather", input_schema: { type: "object" } },
        { type: "custom", name: "dummy_custom", input_schema: { type: "object" } },
        { type: "bash_20250124", name: "bash" },
        { type: "web_search_20250305", name: "web_search" },
        { type: "tool_search_tool_regex_20251119", name: "tool_search" }
      ]
    }))).toEqual(["web_search_20250305", "tool_search_tool_regex_20251119"])
  })

  it("names fast mode and one region, but not their standard values, nor any service tier", () => {
    expect(Messages.uncovered(requestWith({ speed: "standard", inference_geo: "global", service_tier: "auto" })))
      .toEqual([])

    expect(Messages.uncovered(requestWith({ speed: "fast", inference_geo: "us" }))).toEqual([
      "inference_geo: \"us\"",
      "speed: \"fast\""
    ])
  })
})

describe("Messages.errorTypeOf", () => {
  it("names an error's kind by its status, as Anthropic does", () => {
    const statuses = [400, 401, 402, 403, 404, 408, 409, 413, 429, 500, 502, 503, 504, 529]

    expect(statuses.map(Messages.errorTypeOf)).toEqual([
      "invalid_request_error",
      "authentication_error",
      "billing_error",
      "permission_error",
      "not_found_error",
      "timeout_error",
      "invalid_request_error",
      "request_too_large",
      "rate_limit_error",
      "api_error",
      "api_error",
      "api_error",
      "timeout_error",
      "overloaded_error"
    ])
  })
})

describe("Messages.encodeEvent", () => {
  it("writes a whole message with only the keys Ambral's format names, each block as it came", () => {
    const written = JSON.parse(encoded(ClientRequest.Event.cases.Message.make({ message: message() }), "Whole"))
    const { provider: _, ...ambral } = answer

    expect(written).toEqual(ambral)
    expect(JSON.stringify(written.content)).toBe(JSON.stringify(answer.content))
  })

  it("writes an error in Anthropic's envelope, of its kind when Anthropic's SDKs know it, else api_error", () => {
    expect(JSON.parse(encoded(failed("overloaded_error"), "Whole"))).toEqual({
      type: "error",
      error: { type: "overloaded_error", message: "dummy", code: "dummy_code" },
      request_id: id
    })
    expect(JSON.parse(encoded(failed("upstream_error"), "Whole")).error.type).toBe("api_error")
    // Anthropic's SDKs raise only on an event named `error`
    // (https://github.com/anthropics/anthropic-sdk-typescript/blob/main/src/core/streaming.ts).
    expect(encoded(failed("upstream_error"), "Stream")).toMatch(/^event: error\ndata: \{.*"type":"api_error".*\}\n\n$/)
  })

  it("writes a context window exceeded in Anthropic's words, with Ambral's code, streamed or whole", () => {
    const tokens = Tokens.TokenCount.make
    const tooLong = ClientRequest.contextExceeded({ tokens: tokens(213_462), window: tokens(200_000) })

    expect(JSON.parse(encoded(tooLong, "Whole"))).toEqual({
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "prompt is too long: 213462 tokens > 200000 maximum",
        code: "context_length_exceeded"
      },
      request_id: id
    })
    expect(encoded(tooLong, "Stream")).toBe(`event: error\ndata: ${encoded(tooLong, "Whole")}\n\n`)
    expect(JSON.parse(encoded(ClientRequest.contextExceeded({ window: tokens(200_000) }), "Whole")).error.message).toBe(
      "prompt is too long for the model's context window of 200000 tokens"
    )
    expect(JSON.parse(encoded(ClientRequest.contextExceeded({}), "Whole")).error.message).toBe(
      "prompt is too long for the model's context window"
    )
  })

  it("keeps a client from going idle: a newline before a whole body, a ping in a stream", () => {
    const keepalive = ClientRequest.Event.cases.Keepalive.make({})

    expect(encoded(keepalive, "Whole")).toBe("\n")
    expect(encoded(keepalive, "Stream")).toBe("event: ping\ndata: {\"type\":\"ping\"}\n\n")
  })

  it("writes an event in Chat Completions' format as the answer that couldn't be read", () => {
    const chunk = ClientRequest.Event.cases.Chunk.make({
      chunk: Schema.decodeSync(ChatCompletions.Chunk)({ id: "gen-1", model: "dummy/model", choices: [] })
    })

    expect(JSON.parse(encoded(chunk, "Whole")).error).toMatchObject({ type: "api_error", code: "malformed_response" })
  })

  it.effect("ends a stream with its last event, with no marker after it", () =>
    Effect.gen(function*() {
      const keepalive = ClientRequest.Event.cases.Keepalive.make({})
      const written = yield* Stream.runCollect(Messages.encodeEvents("Stream", id)(Stream.make(keepalive)))

      expect(written.map((bytes) => decoder.decode(bytes))).toEqual([encoded(keepalive, "Stream")])
    }))
})

const fixtureStream = anthropicResponses.streams[0]!

const fixtureWhole = anthropicResponses.messages[1]!

const decodeStreamEvent = Schema.decodeUnknownSync(Schema.fromJsonString(Messages.StreamEvent))

const streamedOf = (events: ReadonlyArray<string>): ReadonlyArray<ClientRequest.Event> =>
  Effect.runSync(Stream.runCollect(EventStream.split(Stream.make(new TextEncoder().encode(events.join("")))))).flatMap(
    (event) =>
      Predicate.isTagged(event, "Data") && event.event !== "ping"
        ? [ClientRequest.Event.cases.MessageEvent.make({ event: decodeStreamEvent(event.data) })]
        : []
  )

const encodedBack = (events: ReadonlyArray<ClientRequest.Event>) => {
  const written = Effect.runSync(Stream.runCollect(Messages.encodeEvents("Stream", id)(Stream.fromIterable(events))))

  return Effect.runSync(Stream.runCollect(EventStream.split(Stream.fromIterable(written)))).flatMap((event) =>
    Predicate.isTagged(event, "Data") ? [{ name: event.event, data: event.data }] : []
  )
}

describe("Messages.encodeEvents, over a stream", () => {
  it("writes each stream event as a server-sent event named by its type, which reads back as it was", () => {
    const events = streamedOf(fixtureStream.events)
    const read = encodedBack(events)

    expect(read.map(({ name }) => name)).toEqual(
      events.map((event) => ClientRequest.Event.guards.MessageEvent(event) ? event.event.type : undefined)
    )
    expect(read.map(({ data }) => ClientRequest.Event.cases.MessageEvent.make({ event: decodeStreamEvent(data) })))
      .toEqual(events)
  })

  it("streams what the whole answer holds: folded as verifiers folds a stream, its Response is the whole one's", () => {
    const folded = encodedBack(streamedOf(fixtureStream.events)).map(({ data }) => decodeStreamEvent(data)).reduce(
      Anthropic.feed,
      Anthropic.emptyParser
    )

    expect(Anthropic.finish(folded)).toEqual(Option.some(Anthropic.responseFromWire(fixtureWhole.message)))
  })
})

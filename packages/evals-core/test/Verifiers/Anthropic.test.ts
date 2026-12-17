import { describe, expect, it } from "@effect/vitest"
import { Anthropic, EventStream, Messages } from "@measuredintelligence/evals-core"
import { anthropicRequests, anthropicResponses } from "@measuredintelligence/evals-core/fixtures/verifiers/anthropic"
import { Effect, Match, Option, Schema, Stream } from "effect"

describe("Anthropic.responseFromWire", () => {
  it("builds the Response verifiers' Anthropic dialect builds, on every fixture answer", () => {
    for (const { message, name, response } of anthropicResponses.messages) {
      expect({ name, response: Anthropic.responseFromWire(message) }).toEqual({ name, response })
    }
  })
})

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(Messages.StreamEvent))

const encoder = new TextEncoder()

const streamEventsOf = (events: ReadonlyArray<string>): ReadonlyArray<Messages.StreamEvent> =>
  Effect.runSync(Stream.runCollect(EventStream.split(Stream.make(encoder.encode(events.join("")))))).flatMap((event) =>
    Match.valueTags(event, {
      Data: ({ data, event: name }) => name === "ping" ? [] : [decodeEvent(data)],
      Comment: () => []
    })
  )

describe("Anthropic stream parser", () => {
  it("builds the Response verifiers' AnthropicStreamParser builds, on every fixture stream", () => {
    for (const { events, name, response } of anthropicResponses.streams) {
      const parser = streamEventsOf(events).reduce(Anthropic.feed, Anthropic.emptyParser)
      expect({ name, response: Anthropic.finish(parser) }).toEqual({ name, response: Option.some(response) })
    }
  })

  it("has no Response for a stream that never started", () => {
    const [stream] = anthropicResponses.streams
    const unstarted = streamEventsOf(stream?.events ?? []).filter((event) => event.type !== "message_start")

    expect(Anthropic.finish(unstarted.reduce(Anthropic.feed, Anthropic.emptyParser))).toEqual(Option.none())
  })

  it("keeps the input a tool use started with when the JSON streamed for it was cut short", () => {
    const [stream] = anthropicResponses.streams

    const cut = streamEventsOf(stream?.events ?? []).filter((event) =>
      !(event.type === "content_block_delta" && JSON.stringify(event.delta).endsWith("}\"}"))
    )

    const response = Anthropic.finish(cut.reduce(Anthropic.feed, Anthropic.emptyParser))
    expect(Option.map(response, ({ message }) => message.tool_calls?.map((call) => call.arguments))).toEqual(
      Option.some(["{}"])
    )
  })

  it("keeps the usage its start reported where the delta sends null, rather than pricing fewer tokens", () => {
    const [stream] = anthropicResponses.streams

    const nulled = streamEventsOf(stream?.events ?? []).map((event) =>
      event.type === "message_delta"
        ? { ...event, usage: { ...event.usage, input_tokens: null, cache_read_input_tokens: null } }
        : event
    )

    const response = Anthropic.finish(nulled.reduce(Anthropic.feed, Anthropic.emptyParser))
    expect(Option.map(response, ({ usage }) => usage)).toEqual(Option.map(
      Anthropic.finish(
        streamEventsOf(stream?.events ?? []).reduce(Anthropic.feed, Anthropic.emptyParser)
      ),
      ({ usage }) => usage
    ))
  })
})

describe("Anthropic.parseRequest", () => {
  it("reads every fixture request's messages and tools as verifiers' Anthropic dialect does, or none where it rejects it", () => {
    for (const { body, name, parsed } of anthropicRequests.requests) {
      expect({ name, parsed: Option.getOrNull(Anthropic.parseRequest(body)) }).toEqual({ name, parsed })
    }
  })
})

describe("Anthropic.parseSampling", () => {
  it("reads every fixture request's sampling as verifiers' Anthropic dialect does", () => {
    for (const { body, name, sampling } of anthropicRequests.requests) {
      expect({ name, sampling: Option.getOrNull(Anthropic.parseSampling(body)) }).toEqual({ name, sampling })
    }
  })
})

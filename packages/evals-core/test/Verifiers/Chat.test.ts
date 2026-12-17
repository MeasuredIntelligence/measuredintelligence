import { describe, expect, it } from "@effect/vitest"
import { Chat, ChatCompletions, Time } from "@measuredintelligence/evals-core"
import { chatResponses } from "@measuredintelligence/evals-core/fixtures/verifiers/chatResponses"
import { recording } from "@measuredintelligence/evals-core/fixtures/verifiers/recording"
import { Option } from "effect"

const chunksOf = (events: ReadonlyArray<string>): ReadonlyArray<ChatCompletions.Chunk> =>
  events.flatMap((event) => {
    const data = event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim())
      .join("\n")

    return data === "" || data === "[DONE]" ? [] : [Option.getOrThrow(ChatCompletions.decodeChunk(data))]
  })

const at = Time.EpochMillis.make(1_760_000_123_456)

describe("Chat stream parser", () => {
  it("builds the Response verifiers' ChatStreamParser builds, on every fixture stream", () => {
    for (const stream of chatResponses.streams) {
      const parser = chunksOf(stream.events).reduce(Chat.feed, Chat.emptyParser)
      expect({ name: stream.name, response: Chat.finish(parser, at) }).toEqual({
        name: stream.name,
        response: stream.response
      })
    }
  })

  it("answers a stream that sent no chunk as verifiers does: an empty reply at `at`, finished by stop", () => {
    expect(Chat.finish(Chat.emptyParser, at)).toEqual({
      id: "vf-intercept",
      created: Math.floor(at / 1000),
      model: "",
      message: { role: "assistant" },
      finish_reason: "stop"
    })
  })
})

describe("Chat.responseFromWire", () => {
  it("builds the Response verifiers' response_from_wire builds, on every fixture completion", () => {
    for (const { name, completion, response } of chatResponses.completions) {
      expect({ name, response: Chat.responseFromWire(completion) }).toEqual({ name, response: Option.some(response) })
    }
  })

  it("has no Response for a completion without a choice", () => {
    const [first] = chatResponses.completions
    expect(first).toBeDefined()
    expect(Chat.responseFromWire({ ...first!.completion, choices: [] })).toEqual(Option.none())
  })
})

describe("Chat.messageToWire", () => {
  it("writes each message as verifiers' message_to_wire writes it, every fixture reply and message", () => {
    const fixtures = [
      ...[...chatResponses.streams, ...chatResponses.completions].map(({ name, response, wire }) => ({
        name,
        message: response.message,
        wire
      })),
      ...chatResponses.messages
    ]

    for (const { name, message, wire } of fixtures) {
      expect({ name, wire: Chat.messageToWire(message) }).toEqual({ name, wire })
    }
  })
})

describe("Chat.parseRequest", () => {
  it("reads the messages and tools verifiers' parse_request reads, on every fixture request", () => {
    for (const { name, body, parsed } of recording.requests) {
      expect({ name, parsed: Chat.parseRequest(body) }).toEqual({ name, parsed: Option.fromNullishOr(parsed) })
    }
  })
})

describe("Chat.parseSampling", () => {
  it("records the sampling verifiers' parse_sampling records, on every fixture request", () => {
    for (const { name, body, sampling } of recording.requests) {
      expect({ name, sampling: Chat.parseSampling(body) }).toEqual({ name, sampling: Option.some(sampling) })
    }
  })

  it("records none when a setting isn't of verifiers' type", () => {
    const [first] = recording.requests
    expect(first).toBeDefined()
    expect(Chat.parseSampling({ ...first!.body, temperature: "warm" })).toEqual(Option.none())
  })
})

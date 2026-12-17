import { describe, expect, it } from "@effect/vitest"
import { EventStream } from "@measuredintelligence/evals-core"
import { Effect, Exit, Match, Predicate, Stream } from "effect"
import { Headers } from "effect/http"

const encoder = new TextEncoder()

const textOf = (event: EventStream.SseEvent): string =>
  Match.valueTags(event, { Data: ({ data }) => data, Comment: () => ":" })

const split = (chunks: ReadonlyArray<Uint8Array | string>) =>
  Effect.runSync(Stream.runCollect(EventStream.split(
    Stream.fromIterable(chunks.map((chunk) => Predicate.isString(chunk) ? encoder.encode(chunk) : chunk))
  ))).map(textOf)

const splitAt = (bytes: Uint8Array, at: number) => [bytes.subarray(0, at), bytes.subarray(at)]

const named = (chunks: ReadonlyArray<Uint8Array>) =>
  Effect.runSync(Stream.runCollect(EventStream.split(Stream.fromIterable(chunks)))).map((event) =>
    Match.valueTags(event, { Data: ({ data, event: name }) => [name, data], Comment: () => [] })
  )

describe("EventStream.split", () => {
  it("is the same wherever the bytes are split: an event, a CRLF, a CR, or a UTF-8 character across chunks", () => {
    const bytes = encoder.encode(
      ": OPENROUTER PROCESSING\r\n\r\ndata: Où est 🚚 ?\r\n\r\ndata: — ключ\rdata: twice\r\rdata: [DONE]\n\n"
    )

    const whole = split([bytes])
    expect(whole).toEqual([":", "Où est 🚚 ?", "— ключ\ntwice", "[DONE]"])

    for (let at = 1; at < bytes.length; at++) {
      expect(split(splitAt(bytes, at))).toEqual(whole)
    }
  })

  it("keeps each event's name, its last event: line, wherever the bytes are split", () => {
    const bytes = encoder.encode(
      "event: message_start\r\ndata: {\"a\":1}\r\n\r\ndata: unnamed\n\nevent: first\nevent:  ping \ndata: é\n\n"
    )

    const whole = named([bytes])
    expect(whole).toEqual([["message_start", "{\"a\":1}"], [undefined, "unnamed"], ["ping", "é"]])

    for (let at = 1; at < bytes.length; at++) {
      expect(named(splitAt(bytes, at))).toEqual(whole)
    }
  })

  it("reads a last event that has no blank line after it, once the body ends", () => {
    expect(split(["data: first\n\n", "data: last"])).toEqual(["first", "last"])
  })

  it("skips an event with neither data nor a comment", () => {
    expect(split(["event: ping\n\n", "data: x\n\n"])).toEqual(["x"])
  })

  it("drops the event a failed body was in the middle of, and fails as the body did", () => {
    const failing = Stream.fromIterable([encoder.encode("data: whole\n\ndata: {\"partial\":")]).pipe(
      Stream.concat(Stream.fail("dropped"))
    )

    const seen: Array<string> = []

    const exit = Effect.runSyncExit(
      Stream.runForEach(EventStream.split(failing), (event) => Effect.sync(() => seen.push(textOf(event))))
    )

    expect(seen).toEqual(["whole"])
    expect(exit).toEqual(Exit.fail("dropped"))
  })
})

const hold = (body: Stream.Stream<Uint8Array, string>) => {
  const seen: Array<string> = []

  const exit = Effect.runSyncExit(
    Stream.runForEach(EventStream.hold(body), (held) =>
      Effect.sync(() =>
        seen.push(Match.valueTags(held, {
          Padding: () => "padding",
          Ended: ({ text }) => text
        }))
      ))
  )

  return { seen, exit }
}

const bytes = (...chunks: ReadonlyArray<string>) => Stream.fromIterable(chunks.map((chunk) => encoder.encode(chunk)))

describe("EventStream.hold", () => {
  it("answers each chunk of whitespace before the body as padding, then the body's text once it ends", () => {
    expect(hold(bytes("\n", " \t\r\n", "{\"a\":", " \"é\"}", "\n")).seen).toEqual([
      "padding",
      "padding",
      "{\"a\": \"é\"}\n"
    ])
    expect(hold(bytes("  {}", "  ")).seen).toEqual(["  {}  "])
  })

  it("has no text for a body that fails, and fails as the body did", () => {
    const { exit, seen } = hold(bytes("\n", "{\"a\":").pipe(Stream.concat(Stream.fail("dropped"))))

    expect(seen).toEqual(["padding"])
    expect(exit).toEqual(Exit.fail("dropped"))
  })
})

describe("EventStream.isEventStream", () => {
  it("reads the content type's media type, whatever its parameters and case", () => {
    expect(EventStream.isEventStream(Headers.fromInput({ "content-type": "Text/Event-Stream; charset=utf-8" }))).toBe(
      true
    )
    expect(EventStream.isEventStream(Headers.fromInput({ "content-type": "application/json" }))).toBe(false)
    expect(EventStream.isEventStream(Headers.empty)).toBe(false)
  })
})

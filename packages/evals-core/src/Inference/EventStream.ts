import { Data, Option, Stream } from "effect"
import type { LazyArg } from "effect/Function"
import { Headers } from "effect/http"

export type SseEvent = Data.TaggedEnum<{
  Data: { readonly data: string; readonly event?: string | undefined }
  Comment: {}
}>

const { Comment, Data: DataEvent } = Data.taggedEnum<SseEvent>()

export const hasContentType = (headers: Headers.Headers, type: string): boolean =>
  Option.exists(Headers.get(headers, "content-type"), (named) => named.split(";")[0]?.trim().toLowerCase() === type)

export const isEventStream = (headers: Headers.Headers): boolean => hasContentType(headers, "text/event-stream")

const LF = 0x0a

const CR = 0x0d

const eventEnd = (bytes: Uint8Array): Option.Option<{ readonly end: number; readonly next: number }> => {
  let lineStart = 0

  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]

    if (byte !== LF && byte !== CR) continue

    // A trailing CR may be half of a CRLF split across chunks:
    // https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream
    if (byte === CR && i === bytes.length - 1) return Option.none()
    const terminator = byte === CR && bytes[i + 1] === LF ? 2 : 1

    if (i === lineStart && i > 0) return Option.some({ end: i, next: i + terminator })
    lineStart = i + terminator
    i += terminator - 1
  }

  return Option.none()
}

const decoder = new TextDecoder()

const valuesOf = (lines: ReadonlyArray<string>, field: string): ReadonlyArray<string> =>
  lines.flatMap((line) => line.startsWith(field) ? [line.slice(field.length).trim()] : [])

const eventOf = (bytes: Uint8Array): ReadonlyArray<SseEvent> => {
  const lines = decoder.decode(bytes).split(/\r\n|\r|\n/)
  const data = valuesOf(lines, "data:")

  if (data.length > 0) return [DataEvent({ data: data.join("\n"), event: valuesOf(lines, "event:").at(-1) })]

  return lines.some((line) => line.startsWith(":")) ? [Comment()] : []
}

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  if (a.length === 0) return b
  const joined = new Uint8Array(a.length + b.length)
  joined.set(a)
  joined.set(b, a.length)

  return joined
}

// Not mapAccum's onHalt, which runs when the stream fails too:
// https://github.com/Effect-TS/effect/blob/effect@4.1.4/packages/effect/src/Channel.ts#L3965-L3971
export const mapAccumToEnd = <S, A, B, E, R>(
  self: Stream.Stream<A, E, R>,
  initial: LazyArg<S>,
  step: (state: S, element: A) => readonly [S, ReadonlyArray<B>],
  end: (state: S) => ReadonlyArray<B>
): Stream.Stream<B, E, R> =>
  self.pipe(
    Stream.map(Option.some),
    Stream.concat(Stream.succeed(Option.none<A>())),
    Stream.mapAccum(initial, (state, element: Option.Option<A>): readonly [S, ReadonlyArray<B>] =>
      Option.match(element, {
        onNone: () => [initial(), end(state)],
        onSome: (each) => step(state, each)
      }))
  )

export const joined = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0))
  let offset = 0

  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }

  return bytes
}

const drain = (pending: Uint8Array): readonly [Uint8Array, ReadonlyArray<SseEvent>] => {
  const events: Array<SseEvent> = []
  let rest = pending

  for (let bounds = eventEnd(rest); Option.isSome(bounds); bounds = eventEnd(rest)) {
    events.push(...eventOf(rest.subarray(0, bounds.value.end)))
    rest = rest.subarray(bounds.value.next)
  }

  return [rest, events]
}

// Not effect's Sse, which drops comment lines, and with them keepalives such as OpenRouter's `: OPENROUTER PROCESSING`:
// https://github.com/Effect-TS/effect/blob/effect@4.1.4/packages/effect/src/encoding/Sse.ts#L394-L411,
// https://openrouter.ai/docs/api-reference/streaming
export const split = <E, R>(body: Stream.Stream<Uint8Array, E, R>): Stream.Stream<SseEvent, E, R> =>
  mapAccumToEnd(
    body,
    (): Uint8Array => new Uint8Array(0),
    (pending, bytes) => drain(concat(pending, bytes)),
    (pending) => pending.length === 0 ? [] : eventOf(pending)
  )

export type Held = Data.TaggedEnum<{
  Padding: {}
  Ended: { readonly text: string }
}>

const { Ended, Padding } = Data.taggedEnum<Held>()

const WHITESPACE: ReadonlySet<number> = new Set([0x20, 0x09, LF, CR])

const isPadding = (bytes: Uint8Array): boolean => bytes.length > 0 && bytes.every((byte) => WHITESPACE.has(byte))

export const hold = <E, R>(body: Stream.Stream<Uint8Array, E, R>): Stream.Stream<Held, E, R> =>
  mapAccumToEnd(
    body,
    (): Array<Uint8Array> => [],
    (chunks, bytes): readonly [Array<Uint8Array>, ReadonlyArray<Held>] => {
      if (chunks.length === 0 && isPadding(bytes)) return [chunks, [Padding()]]
      chunks.push(bytes)

      return [chunks, []]
    },
    (chunks) => [Ended({ text: decoder.decode(joined(chunks)) })]
  )

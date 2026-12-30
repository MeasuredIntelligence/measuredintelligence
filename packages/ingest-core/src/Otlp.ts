import { Wire } from "@measuredintelligence/evals-core/schemas"
import { Data, Match, Option, Predicate, Result, Schema } from "effect"
import { Base64, Hex } from "effect/encoding"
import { DecodeError, DecodeReason, ExportReceipt, SpanId, TraceId } from "./OtlpWire.ts"

export { DecodeError, DecodeReason, ExportReceipt, SpanId, TraceId }

export type AnyValue =
  | { readonly _tag: "String"; readonly value: string }
  | { readonly _tag: "Bool"; readonly value: boolean }
  | { readonly _tag: "Int"; readonly value: bigint }
  | { readonly _tag: "Double"; readonly value: number }
  | { readonly _tag: "Array"; readonly values: ReadonlyArray<AnyValue> }
  | { readonly _tag: "KvList"; readonly values: ReadonlyArray<KeyValue> }
  | { readonly _tag: "Bytes"; readonly value: string }

export interface KeyValue {
  readonly key: string
  readonly value: AnyValue
}

interface Resource {
  readonly attributes: ReadonlyArray<KeyValue>
}

interface Scope {
  readonly name: string
  readonly version?: string | undefined
  readonly attributes: ReadonlyArray<KeyValue>
}

export interface Event {
  readonly name: string
  readonly timeUnixNano?: bigint | undefined
  readonly attributes: ReadonlyArray<KeyValue>
}

const StatusCode = Schema.Literals(["unset", "ok", "error"]).annotate({ identifier: "OtlpStatusCode" })

type StatusCode = typeof StatusCode.Type

export interface Status {
  readonly code: StatusCode
  readonly message?: string | undefined
}

export interface Span {
  readonly traceId: TraceId
  readonly spanId: SpanId
  readonly parentSpanId?: SpanId | undefined
  readonly name: string
  readonly kind: number
  readonly startTimeUnixNano?: bigint | undefined
  readonly endTimeUnixNano?: bigint | undefined
  readonly attributes: ReadonlyArray<KeyValue>
  readonly events: ReadonlyArray<Event>
  readonly status?: Status | undefined
}

interface ScopeSpans {
  readonly scope?: Scope | undefined
  readonly spans: ReadonlyArray<Span>
}

interface ResourceSpans {
  readonly resource?: Resource | undefined
  readonly scopeSpans: ReadonlyArray<ScopeSpans>
}

export interface ExportTraces {
  readonly resourceSpans: ReadonlyArray<ResourceSpans>
}

const AnyValueOf = Data.taggedEnum<AnyValue>()

const MAX_DEPTH = 32

const MAX_UINT64 = (1n << 64n) - 1n

const MIN_INT64 = -(1n << 63n)

const MAX_INT64 = (1n << 63n) - 1n

const MIN_INT32 = -2147483648

const MAX_INT32 = 2147483647

const MAX_TAG = 0xffffffffn

const UNSIGNED_DECIMAL = /^[0-9]+$/

const SIGNED_DECIMAL = /^-?[0-9]+$/

const ZERO_SPAN_ID = "0".repeat(16)

const decodeUtf8 = Schema.decodeOption(Wire.Utf8Bytes)

const encodeUtf8 = Schema.encodeSync(Wire.Utf8Bytes)

const decodeTraceIdOption = Schema.decodeUnknownOption(TraceId)

const decodeSpanIdOption = Schema.decodeUnknownOption(SpanId)

const decodeJsonRoot = Schema.decodeUnknownOption(Schema.JsonObject)

const failDecode = (reason: DecodeReason): Result.Result<never, DecodeError> => Result.fail(new DecodeError({ reason }))

const parseTraceIdHex = (raw: string): Result.Result<TraceId, DecodeError> =>
  Result.fromOption(decodeTraceIdOption(raw.toLowerCase()), () => new DecodeError({ reason: "invalid_id" }))

const parseSpanIdHex = (raw: string): Result.Result<SpanId, DecodeError> =>
  Result.fromOption(decodeSpanIdOption(raw.toLowerCase()), () => new DecodeError({ reason: "invalid_id" }))

const parseParentSpanIdHex = (raw: string): Result.Result<Option.Option<SpanId>, DecodeError> => {
  if (raw === "") return Result.succeedNone

  const lower = raw.toLowerCase()

  if (lower === ZERO_SPAN_ID) return Result.succeedNone

  return Result.map(
    Result.fromOption(decodeSpanIdOption(lower), () => new DecodeError({ reason: "invalid_id" })),
    Option.some
  )
}

const parseTraceIdBytes = (bytes: Uint8Array): Result.Result<TraceId, DecodeError> => {
  if (bytes.byteLength !== 16) return failDecode("invalid_id")

  return parseTraceIdHex(Hex.encode(bytes))
}

const parseSpanIdBytes = (bytes: Uint8Array): Result.Result<SpanId, DecodeError> => {
  if (bytes.byteLength !== 8) return failDecode("invalid_id")

  return parseSpanIdHex(Hex.encode(bytes))
}

const parseParentSpanIdBytes = (bytes: Uint8Array): Result.Result<Option.Option<SpanId>, DecodeError> => {
  if (bytes.byteLength === 0) return Result.succeedNone

  if (bytes.byteLength !== 8) return failDecode("invalid_id")

  return parseParentSpanIdHex(Hex.encode(bytes))
}

interface WireCursor {
  readonly bytes: Uint8Array
  readonly view: DataView
  pos: number
  readonly end: number
}

interface WireTag {
  readonly fieldNumber: number
  readonly wireType: number
}

const makeCursor = (bytes: Uint8Array): WireCursor => ({
  bytes,
  view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  pos: 0,
  end: bytes.byteLength
})

const subCursor = (cursor: WireCursor, start: number, end: number): WireCursor => ({
  bytes: cursor.bytes,
  view: cursor.view,
  pos: start,
  end
})

const readVarint64 = (cursor: WireCursor): Result.Result<bigint, DecodeError> => {
  let result = 0n
  let shift = 0n

  while (shift <= 63n) {
    if (cursor.pos >= cursor.end) return failDecode("invalid_protobuf")

    const byte = cursor.bytes[cursor.pos]

    if (byte === undefined) return failDecode("invalid_protobuf")

    cursor.pos += 1

    if (shift === 63n && byte > 0x01) return failDecode("invalid_protobuf")

    result |= BigInt(byte & 0x7f) << shift

    if ((byte & 0x80) === 0) return Result.succeed(result)

    shift += 7n
  }

  return failDecode("invalid_protobuf")
}

const readTag = (cursor: WireCursor): Result.Result<WireTag, DecodeError> =>
  Result.flatMap(readVarint64(cursor), (tag) => {
    if (tag === 0n || tag > MAX_TAG) return failDecode("invalid_protobuf")

    const fieldNumber = Number(tag >> 3n)

    if (fieldNumber === 0) return failDecode("invalid_protobuf")

    return Result.succeed({ fieldNumber, wireType: Number(tag & 7n) })
  })

const readFixed64 = (cursor: WireCursor): Result.Result<bigint, DecodeError> => {
  if (cursor.end - cursor.pos < 8) return failDecode("invalid_protobuf")

  const value = cursor.view.getBigUint64(cursor.pos, true)
  cursor.pos += 8

  return Result.succeed(value)
}

const readDouble = (cursor: WireCursor): Result.Result<number, DecodeError> => {
  if (cursor.end - cursor.pos < 8) return failDecode("invalid_protobuf")

  const value = cursor.view.getFloat64(cursor.pos, true)
  cursor.pos += 8

  return Result.succeed(value)
}

const readLengthRange = (cursor: WireCursor): Result.Result<readonly [number, number], DecodeError> =>
  Result.flatMap(readVarint64(cursor), (length) => {
    const remaining = cursor.end - cursor.pos

    if (length > BigInt(remaining)) return failDecode("invalid_protobuf")

    const start = cursor.pos
    const end = start + Number(length)
    cursor.pos = end

    return Result.succeed([start, end] as const)
  })

const readBytes = (cursor: WireCursor): Result.Result<Uint8Array, DecodeError> =>
  Result.map(readLengthRange(cursor), ([start, end]) => cursor.bytes.subarray(start, end))

const readSubCursor = (cursor: WireCursor): Result.Result<WireCursor, DecodeError> =>
  Result.map(readLengthRange(cursor), ([start, end]) => subCursor(cursor, start, end))

const readString = (cursor: WireCursor): Result.Result<string, DecodeError> =>
  Result.flatMap(readBytes(cursor), (slice) =>
    Option.match(decodeUtf8(slice), {
      onNone: () => failDecode("invalid_protobuf"),
      onSome: (text) => Result.succeed(text)
    }))

const skipField = (cursor: WireCursor, wireType: number): Result.Result<void, DecodeError> => {
  switch (wireType) {
    case 0:
      return Result.map(readVarint64(cursor), () => undefined)
    case 1:
      if (cursor.end - cursor.pos < 8) return failDecode("invalid_protobuf")

      cursor.pos += 8

      return Result.succeed(undefined)
    case 2:
      return Result.map(readLengthRange(cursor), () => undefined)
    case 5:
      if (cursor.end - cursor.pos < 4) return failDecode("invalid_protobuf")

      cursor.pos += 4

      return Result.succeed(undefined)
    default:
      return failDecode("invalid_protobuf")
  }
}

const expectWireType = (actual: number, expected: number): Result.Result<void, DecodeError> =>
  actual === expected ? Result.succeed(undefined) : failDecode("invalid_protobuf")

const decodePbStatusCode = (value: bigint): StatusCode => {
  const code = Number(BigInt.asIntN(32, value))

  switch (code) {
    case 1:
      return "ok"
    case 2:
      return "error"
    default:
      return "unset"
  }
}

const decodePbArrayValues = (
  cursor: WireCursor,
  depth: number,
  out: Array<AnyValue>
): Result.Result<void, DecodeError> =>
  Result.gen(function*() {
    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      if (fieldNumber === 1) {
        yield* expectWireType(wireType, 2)
        const child = yield* readSubCursor(cursor)
        const decoded = yield* decodePbAnyValue(child, depth)

        if (Option.isSome(decoded)) out.push(decoded.value)
      } else {
        yield* skipField(cursor, wireType)
      }
    }
  })

const decodePbKvEntries = (
  cursor: WireCursor,
  depth: number,
  out: Array<KeyValue>
): Result.Result<void, DecodeError> =>
  Result.gen(function*() {
    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      if (fieldNumber === 1) {
        yield* expectWireType(wireType, 2)
        const child = yield* readSubCursor(cursor)
        const decoded = yield* decodePbKeyValue(child, depth)

        if (Option.isSome(decoded)) out.push(decoded.value)
      } else {
        yield* skipField(cursor, wireType)
      }
    }
  })

interface MutableAnyValue {
  value: Option.Option<AnyValue>
  array: Option.Option<Array<AnyValue>>
  kvList: Option.Option<Array<KeyValue>>
}

const emptyMutableAnyValue = (): MutableAnyValue => ({
  value: Option.none(),
  array: Option.none(),
  kvList: Option.none()
})

const decodePbAnyValueInto = (
  cursor: WireCursor,
  depth: number,
  state: MutableAnyValue
): Result.Result<void, DecodeError> =>
  Result.gen(function*() {
    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      switch (fieldNumber) {
        case 1: {
          yield* expectWireType(wireType, 2)
          const text = yield* readString(cursor)
          state.value = Option.some(AnyValueOf.String({ value: text }))
          state.array = Option.none()
          state.kvList = Option.none()
          break
        }

        case 2: {
          yield* expectWireType(wireType, 0)
          const flag = yield* readVarint64(cursor)
          state.value = Option.some(AnyValueOf.Bool({ value: flag !== 0n }))
          state.array = Option.none()
          state.kvList = Option.none()
          break
        }

        case 3: {
          yield* expectWireType(wireType, 0)
          const raw = yield* readVarint64(cursor)
          state.value = Option.some(AnyValueOf.Int({ value: BigInt.asIntN(64, raw) }))
          state.array = Option.none()
          state.kvList = Option.none()
          break
        }

        case 4: {
          yield* expectWireType(wireType, 1)
          const num = yield* readDouble(cursor)
          state.value = Option.some(AnyValueOf.Double({ value: num }))
          state.array = Option.none()
          state.kvList = Option.none()
          break
        }

        case 5: {
          yield* expectWireType(wireType, 2)

          if (depth + 1 > MAX_DEPTH) return yield* failDecode("invalid_protobuf")

          const child = yield* readSubCursor(cursor)

          const target = Option.match(state.array, {
            onSome: (existing) => existing,
            onNone: () => {
              const fresh: Array<AnyValue> = []
              state.array = Option.some(fresh)
              state.kvList = Option.none()
              state.value = Option.some(AnyValueOf.Array({ values: fresh }))

              return fresh
            }
          })

          yield* decodePbArrayValues(child, depth + 1, target)
          break
        }

        case 6: {
          yield* expectWireType(wireType, 2)

          if (depth + 1 > MAX_DEPTH) return yield* failDecode("invalid_protobuf")

          const child = yield* readSubCursor(cursor)

          const target = Option.match(state.kvList, {
            onSome: (existing) => existing,
            onNone: () => {
              const fresh: Array<KeyValue> = []
              state.kvList = Option.some(fresh)
              state.array = Option.none()
              state.value = Option.some(AnyValueOf.KvList({ values: fresh }))

              return fresh
            }
          })

          yield* decodePbKvEntries(child, depth + 1, target)
          break
        }

        case 7: {
          yield* expectWireType(wireType, 2)
          const raw = yield* readBytes(cursor)
          state.value = Option.some(AnyValueOf.Bytes({ value: Base64.encode(raw) }))
          state.array = Option.none()
          state.kvList = Option.none()
          break
        }

        default:
          yield* skipField(cursor, wireType)
      }
    }
  })

const decodePbAnyValue = (
  cursor: WireCursor,
  depth: number
): Result.Result<Option.Option<AnyValue>, DecodeError> => {
  const state = emptyMutableAnyValue()

  return Result.map(decodePbAnyValueInto(cursor, depth, state), () => state.value)
}

const decodePbKeyValue = (
  cursor: WireCursor,
  depth: number
): Result.Result<Option.Option<KeyValue>, DecodeError> =>
  Result.gen(function*() {
    let key = ""
    const state = emptyMutableAnyValue()

    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      switch (fieldNumber) {
        case 1:
          yield* expectWireType(wireType, 2)
          key = yield* readString(cursor)
          break
        case 2: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)
          yield* decodePbAnyValueInto(child, depth, state)

          break
        }

        default:
          yield* skipField(cursor, wireType)
      }
    }

    return Option.map(state.value, (inner) => ({ key, value: inner }))
  })

const decodePbResourceInto = (
  cursor: WireCursor,
  attributes: Array<KeyValue>
): Result.Result<void, DecodeError> =>
  Result.gen(function*() {
    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      if (fieldNumber === 1) {
        yield* expectWireType(wireType, 2)
        const child = yield* readSubCursor(cursor)
        const kv = yield* decodePbKeyValue(child, 0)

        if (Option.isSome(kv)) attributes.push(kv.value)
      } else {
        yield* skipField(cursor, wireType)
      }
    }
  })

interface MutableScope {
  name: string
  version: Option.Option<string>
  readonly attributes: Array<KeyValue>
}

const decodePbScopeInto = (
  cursor: WireCursor,
  state: MutableScope
): Result.Result<void, DecodeError> =>
  Result.gen(function*() {
    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      switch (fieldNumber) {
        case 1:
          yield* expectWireType(wireType, 2)
          state.name = yield* readString(cursor)
          break
        case 2:
          yield* expectWireType(wireType, 2)
          state.version = Option.some(yield* readString(cursor))
          break
        case 3: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)
          const kv = yield* decodePbKeyValue(child, 0)

          if (Option.isSome(kv)) state.attributes.push(kv.value)

          break
        }

        default:
          yield* skipField(cursor, wireType)
      }
    }
  })

const decodePbEvent = (cursor: WireCursor): Result.Result<Event, DecodeError> =>
  Result.gen(function*() {
    let timeUnixNano: Option.Option<bigint> = Option.none()
    let name = ""
    const attributes: Array<KeyValue> = []

    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      switch (fieldNumber) {
        case 1:
          yield* expectWireType(wireType, 1)
          timeUnixNano = Option.some(yield* readFixed64(cursor))
          break
        case 2:
          yield* expectWireType(wireType, 2)
          name = yield* readString(cursor)
          break
        case 3: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)
          const kv = yield* decodePbKeyValue(child, 0)

          if (Option.isSome(kv)) attributes.push(kv.value)

          break
        }

        default:
          yield* skipField(cursor, wireType)
      }
    }

    return Wire.compact<Event>({
      name,
      timeUnixNano: Option.getOrUndefined(timeUnixNano),
      attributes
    })
  })

const decodePbStatus = (
  cursor: WireCursor,
  existing: Option.Option<Status>
): Result.Result<Status, DecodeError> =>
  Result.gen(function*() {
    let code: StatusCode = Option.match(existing, { onNone: () => "unset", onSome: (prev) => prev.code })

    let message: Option.Option<string> = Option.flatMap(existing, (prev) => Option.fromUndefinedOr(prev.message))

    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      switch (fieldNumber) {
        case 2:
          yield* expectWireType(wireType, 2)
          message = Option.some(yield* readString(cursor))
          break
        case 3:
          yield* expectWireType(wireType, 0)
          code = decodePbStatusCode(yield* readVarint64(cursor))
          break
        default:
          yield* skipField(cursor, wireType)
      }
    }

    return Wire.compact<Status>({ code, message: Option.getOrUndefined(message) })
  })

const decodePbSpan = (cursor: WireCursor): Result.Result<Span, DecodeError> =>
  Result.gen(function*() {
    let traceIdBytes: Uint8Array = new Uint8Array(0)
    let spanIdBytes: Uint8Array = new Uint8Array(0)
    let parentSpanIdBytes: Uint8Array = new Uint8Array(0)
    let name = ""
    let kind = 0
    let startTimeUnixNano: Option.Option<bigint> = Option.none()
    let endTimeUnixNano: Option.Option<bigint> = Option.none()
    const attributes: Array<KeyValue> = []
    const events: Array<Event> = []
    let status: Option.Option<Status> = Option.none()

    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      switch (fieldNumber) {
        case 1:
          yield* expectWireType(wireType, 2)
          traceIdBytes = yield* readBytes(cursor)
          break
        case 2:
          yield* expectWireType(wireType, 2)
          spanIdBytes = yield* readBytes(cursor)
          break
        case 4:
          yield* expectWireType(wireType, 2)
          parentSpanIdBytes = yield* readBytes(cursor)
          break
        case 5:
          yield* expectWireType(wireType, 2)
          name = yield* readString(cursor)
          break
        case 6:
          yield* expectWireType(wireType, 0)
          kind = Number(BigInt.asIntN(32, yield* readVarint64(cursor)))
          break
        case 7:
          yield* expectWireType(wireType, 1)
          startTimeUnixNano = Option.some(yield* readFixed64(cursor))
          break
        case 8:
          yield* expectWireType(wireType, 1)
          endTimeUnixNano = Option.some(yield* readFixed64(cursor))
          break
        case 9: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)
          const kv = yield* decodePbKeyValue(child, 0)

          if (Option.isSome(kv)) attributes.push(kv.value)

          break
        }

        case 11: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)
          events.push(yield* decodePbEvent(child))
          break
        }

        case 15: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)
          status = Option.some(yield* decodePbStatus(child, status))
          break
        }

        default:
          yield* skipField(cursor, wireType)
      }
    }

    const traceId = yield* parseTraceIdBytes(traceIdBytes)
    const spanId = yield* parseSpanIdBytes(spanIdBytes)
    const parentSpanId = yield* parseParentSpanIdBytes(parentSpanIdBytes)

    return Wire.compact<Span>({
      traceId,
      spanId,
      parentSpanId: Option.getOrUndefined(parentSpanId),
      name,
      kind,
      startTimeUnixNano: Option.getOrUndefined(startTimeUnixNano),
      endTimeUnixNano: Option.getOrUndefined(endTimeUnixNano),
      attributes,
      events,
      status: Option.getOrUndefined(status)
    })
  })

const decodePbScopeSpans = (cursor: WireCursor): Result.Result<ScopeSpans, DecodeError> =>
  Result.gen(function*() {
    let scopeState: Option.Option<MutableScope> = Option.none()
    const spans: Array<Span> = []

    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      switch (fieldNumber) {
        case 1: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)

          const target = Option.match(scopeState, {
            onSome: (existing) => existing,
            onNone: () => {
              const fresh: MutableScope = { name: "", version: Option.none(), attributes: [] }
              scopeState = Option.some(fresh)

              return fresh
            }
          })

          yield* decodePbScopeInto(child, target)
          break
        }

        case 2: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)
          spans.push(yield* decodePbSpan(child))
          break
        }

        default:
          yield* skipField(cursor, wireType)
      }
    }

    const scope = Option.map(scopeState, (s): Scope =>
      Wire.compact<Scope>({
        name: s.name,
        version: Option.getOrUndefined(s.version),
        attributes: s.attributes
      }))

    return Wire.compact<ScopeSpans>({
      scope: Option.getOrUndefined(scope),
      spans
    })
  })

const decodePbResourceSpans = (cursor: WireCursor): Result.Result<ResourceSpans, DecodeError> =>
  Result.gen(function*() {
    let resourceAttrs: Option.Option<Array<KeyValue>> = Option.none()
    const scopeSpans: Array<ScopeSpans> = []

    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      switch (fieldNumber) {
        case 1: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)

          const target = Option.match(resourceAttrs, {
            onSome: (existing) => existing,
            onNone: () => {
              const fresh: Array<KeyValue> = []
              resourceAttrs = Option.some(fresh)

              return fresh
            }
          })

          yield* decodePbResourceInto(child, target)
          break
        }

        case 2: {
          yield* expectWireType(wireType, 2)
          const child = yield* readSubCursor(cursor)
          scopeSpans.push(yield* decodePbScopeSpans(child))
          break
        }

        default:
          yield* skipField(cursor, wireType)
      }
    }

    const resource = Option.map(resourceAttrs, (attributes): Resource => ({ attributes }))

    return Wire.compact<ResourceSpans>({
      resource: Option.getOrUndefined(resource),
      scopeSpans
    })
  })

export const decodeProtobuf = (bytes: Uint8Array): Result.Result<ExportTraces, DecodeError> =>
  Result.gen(function*() {
    const cursor = makeCursor(bytes)
    const resourceSpans: Array<ResourceSpans> = []

    while (cursor.pos < cursor.end) {
      const { fieldNumber, wireType } = yield* readTag(cursor)

      if (fieldNumber === 1) {
        yield* expectWireType(wireType, 2)
        const child = yield* readSubCursor(cursor)
        resourceSpans.push(yield* decodePbResourceSpans(child))
      } else {
        yield* skipField(cursor, wireType)
      }
    }

    return { resourceSpans }
  })

const fieldOf = (node: Schema.JsonObject, key: string): Option.Option<Schema.Json> => {
  if (!Object.hasOwn(node, key)) return Option.none()

  const value = node[key]

  return value === null || value === undefined ? Option.none() : Option.some(value)
}

const readOptionalJsonString = (
  node: Schema.JsonObject,
  key: string
): Result.Result<Option.Option<string>, DecodeError> =>
  Option.match(fieldOf(node, key), {
    onNone: () => Result.succeedNone,
    onSome: (value) => Predicate.isString(value) ? Result.succeedSome(value) : failDecode("invalid_json")
  })

const readJsonStringOrEmpty = (node: Schema.JsonObject, key: string): Result.Result<string, DecodeError> =>
  Result.map(readOptionalJsonString(node, key), Option.getOrElse(() => ""))

const readJsonSequence = (
  node: Schema.JsonObject,
  key: string
): Result.Result<ReadonlyArray<Schema.Json>, DecodeError> =>
  Option.match(fieldOf(node, key), {
    onNone: () => Result.succeed([]),
    onSome: (value) => Array.isArray(value) ? Result.succeed(value) : failDecode("invalid_json")
  })

const significantDigits = (raw: string): number => {
  const withoutSign = raw.startsWith("-") ? raw.slice(1) : raw
  let i = 0

  while (i < withoutSign.length && withoutSign.charCodeAt(i) === 48) i += 1

  return withoutSign.length - i
}

const decodeJsonUint64 = (value: Schema.Json): Result.Result<bigint, DecodeError> => {
  if (Predicate.isString(value)) {
    if (!UNSIGNED_DECIMAL.test(value) || significantDigits(value) > 20) return failDecode("invalid_timestamp")

    const parsed = BigInt(value)

    return parsed <= MAX_UINT64 ? Result.succeed(parsed) : failDecode("invalid_timestamp")
  }

  if (Predicate.isNumber(value)) {
    return Number.isSafeInteger(value) && value >= 0
      ? Result.succeed(BigInt(value))
      : failDecode("invalid_timestamp")
  }

  return failDecode("invalid_timestamp")
}

const decodeJsonInt64 = (value: Schema.Json): Result.Result<bigint, DecodeError> => {
  if (Predicate.isString(value)) {
    if (!SIGNED_DECIMAL.test(value) || significantDigits(value) > 19) return failDecode("invalid_json")

    const parsed = BigInt(value)

    return parsed >= MIN_INT64 && parsed <= MAX_INT64 ? Result.succeed(parsed) : failDecode("invalid_json")
  }

  if (Predicate.isNumber(value)) {
    return Number.isSafeInteger(value) ? Result.succeed(BigInt(value)) : failDecode("invalid_json")
  }

  return failDecode("invalid_json")
}

const decodeJsonDouble = (value: Schema.Json): Result.Result<number, DecodeError> => {
  if (Predicate.isNumber(value)) return Result.succeed(value)

  if (Predicate.isString(value)) {
    switch (value) {
      case "NaN":
        return Result.succeed(Number.NaN)
      case "Infinity":
        return Result.succeed(Number.POSITIVE_INFINITY)
      case "-Infinity":
        return Result.succeed(Number.NEGATIVE_INFINITY)
      default:
        return failDecode("invalid_json")
    }
  }

  return failDecode("invalid_json")
}

const decodeJsonSpanKind = (value: Schema.Json): Result.Result<number, DecodeError> => {
  if (Predicate.isNumber(value)) {
    return Number.isInteger(value) && value >= MIN_INT32 && value <= MAX_INT32
      ? Result.succeed(value === 0 ? 0 : value)
      : failDecode("invalid_json")
  }

  if (Predicate.isString(value)) {
    switch (value) {
      case "SPAN_KIND_UNSPECIFIED":
        return Result.succeed(0)
      case "SPAN_KIND_INTERNAL":
        return Result.succeed(1)
      case "SPAN_KIND_SERVER":
        return Result.succeed(2)
      case "SPAN_KIND_CLIENT":
        return Result.succeed(3)
      case "SPAN_KIND_PRODUCER":
        return Result.succeed(4)
      case "SPAN_KIND_CONSUMER":
        return Result.succeed(5)
      default:
        return failDecode("invalid_json")
    }
  }

  return failDecode("invalid_json")
}

const decodeJsonStatusCode = (value: Schema.Json): Result.Result<StatusCode, DecodeError> => {
  if (Predicate.isNumber(value)) {
    switch (value) {
      case 0:
        return Result.succeed("unset")
      case 1:
        return Result.succeed("ok")
      case 2:
        return Result.succeed("error")
      default:
        return failDecode("invalid_json")
    }
  }

  if (Predicate.isString(value)) {
    switch (value) {
      case "STATUS_CODE_UNSET":
        return Result.succeed("unset")
      case "STATUS_CODE_OK":
        return Result.succeed("ok")
      case "STATUS_CODE_ERROR":
        return Result.succeed("error")
      default:
        return failDecode("invalid_json")
    }
  }

  return failDecode("invalid_json")
}

const decodeJsonAnyValue = (
  raw: Schema.Json,
  depth: number
): Result.Result<Option.Option<AnyValue>, DecodeError> =>
  Result.gen(function*() {
    if (!Wire.isJsonObject(raw)) return yield* failDecode("invalid_json")

    const stringValue = fieldOf(raw, "stringValue")
    const boolValue = fieldOf(raw, "boolValue")
    const intValue = fieldOf(raw, "intValue")
    const doubleValue = fieldOf(raw, "doubleValue")
    const arrayValue = fieldOf(raw, "arrayValue")
    const kvlistValue = fieldOf(raw, "kvlistValue")
    const bytesValue = fieldOf(raw, "bytesValue")

    const setCount = (Option.isSome(stringValue) ? 1 : 0) +
      (Option.isSome(boolValue) ? 1 : 0) +
      (Option.isSome(intValue) ? 1 : 0) +
      (Option.isSome(doubleValue) ? 1 : 0) +
      (Option.isSome(arrayValue) ? 1 : 0) +
      (Option.isSome(kvlistValue) ? 1 : 0) +
      (Option.isSome(bytesValue) ? 1 : 0)

    if (setCount === 0) return Option.none()

    if (setCount > 1) return yield* failDecode("invalid_json")

    if (Option.isSome(stringValue)) {
      if (!Predicate.isString(stringValue.value)) return yield* failDecode("invalid_json")

      return Option.some(AnyValueOf.String({ value: stringValue.value }))
    }

    if (Option.isSome(boolValue)) {
      if (!Predicate.isBoolean(boolValue.value)) return yield* failDecode("invalid_json")

      return Option.some(AnyValueOf.Bool({ value: boolValue.value }))
    }

    if (Option.isSome(intValue)) {
      const parsed = yield* decodeJsonInt64(intValue.value)

      return Option.some(AnyValueOf.Int({ value: parsed }))
    }

    if (Option.isSome(doubleValue)) {
      const parsed = yield* decodeJsonDouble(doubleValue.value)

      return Option.some(AnyValueOf.Double({ value: parsed }))
    }

    if (Option.isSome(arrayValue)) {
      if (depth + 1 > MAX_DEPTH) return yield* failDecode("invalid_json")

      if (!Wire.isJsonObject(arrayValue.value)) return yield* failDecode("invalid_json")

      const items = yield* readJsonSequence(arrayValue.value, "values")
      const values: Array<AnyValue> = []

      for (const item of items) {
        const decoded = yield* decodeJsonAnyValue(item, depth + 1)

        if (Option.isSome(decoded)) values.push(decoded.value)
      }

      return Option.some(AnyValueOf.Array({ values }))
    }

    if (Option.isSome(kvlistValue)) {
      if (depth + 1 > MAX_DEPTH) return yield* failDecode("invalid_json")

      if (!Wire.isJsonObject(kvlistValue.value)) return yield* failDecode("invalid_json")

      const items = yield* readJsonSequence(kvlistValue.value, "values")
      const values = yield* decodeJsonKeyValues(items, depth + 1)

      return Option.some(AnyValueOf.KvList({ values }))
    }

    if (Option.isSome(bytesValue)) {
      if (!Predicate.isString(bytesValue.value)) return yield* failDecode("invalid_json")

      const decoded = Base64.decodeLenient(bytesValue.value)

      if (Result.isFailure(decoded)) return yield* failDecode("invalid_json")

      return Option.some(AnyValueOf.Bytes({ value: Base64.encode(decoded.success) }))
    }

    return Option.none()
  })

const decodeJsonKeyValue = (
  raw: Schema.Json,
  depth: number
): Result.Result<Option.Option<KeyValue>, DecodeError> =>
  Result.gen(function*() {
    if (!Wire.isJsonObject(raw)) return yield* failDecode("invalid_json")

    const key = yield* readJsonStringOrEmpty(raw, "key")
    const valueField = fieldOf(raw, "value")

    if (Option.isNone(valueField)) return Option.none()

    const value = yield* decodeJsonAnyValue(valueField.value, depth)

    return Option.map(value, (inner) => ({ key, value: inner }))
  })

const decodeJsonKeyValues = (
  items: ReadonlyArray<Schema.Json>,
  depth: number
): Result.Result<ReadonlyArray<KeyValue>, DecodeError> =>
  Result.gen(function*() {
    const out: Array<KeyValue> = []

    for (const item of items) {
      const decoded = yield* decodeJsonKeyValue(item, depth)

      if (Option.isSome(decoded)) out.push(decoded.value)
    }

    return out
  })

const decodeJsonResource = (raw: Schema.Json): Result.Result<Resource, DecodeError> =>
  Result.gen(function*() {
    if (!Wire.isJsonObject(raw)) return yield* failDecode("invalid_json")

    const rawAttributes = yield* readJsonSequence(raw, "attributes")
    const attributes = yield* decodeJsonKeyValues(rawAttributes, 0)

    return { attributes }
  })

const decodeJsonScope = (raw: Schema.Json): Result.Result<Scope, DecodeError> =>
  Result.gen(function*() {
    if (!Wire.isJsonObject(raw)) return yield* failDecode("invalid_json")

    const name = yield* readJsonStringOrEmpty(raw, "name")
    const version = yield* readOptionalJsonString(raw, "version")
    const rawAttributes = yield* readJsonSequence(raw, "attributes")
    const attributes = yield* decodeJsonKeyValues(rawAttributes, 0)

    return Wire.compact<Scope>({
      name,
      version: Option.getOrUndefined(version),
      attributes
    })
  })

const decodeJsonEvent = (raw: Schema.Json): Result.Result<Event, DecodeError> =>
  Result.gen(function*() {
    if (!Wire.isJsonObject(raw)) return yield* failDecode("invalid_json")

    const name = yield* readJsonStringOrEmpty(raw, "name")

    const timeUnixNano = yield* Result.transposeMapOption(
      fieldOf(raw, "timeUnixNano"),
      decodeJsonUint64
    )

    const rawAttributes = yield* readJsonSequence(raw, "attributes")
    const attributes = yield* decodeJsonKeyValues(rawAttributes, 0)

    return Wire.compact<Event>({
      name,
      timeUnixNano: Option.getOrUndefined(timeUnixNano),
      attributes
    })
  })

const decodeJsonStatus = (raw: Schema.Json): Result.Result<Status, DecodeError> =>
  Result.gen(function*() {
    if (!Wire.isJsonObject(raw)) return yield* failDecode("invalid_json")

    const codeOption = yield* Result.transposeMapOption(fieldOf(raw, "code"), decodeJsonStatusCode)
    const code = Option.getOrElse(codeOption, (): StatusCode => "unset")
    const message = yield* readOptionalJsonString(raw, "message")

    return Wire.compact<Status>({
      code,
      message: Option.getOrUndefined(message)
    })
  })

const decodeJsonSpan = (raw: Schema.Json): Result.Result<Span, DecodeError> =>
  Result.gen(function*() {
    if (!Wire.isJsonObject(raw)) return yield* failDecode("invalid_json")

    const rawTraceId = fieldOf(raw, "traceId")

    if (Option.isNone(rawTraceId) || !Predicate.isString(rawTraceId.value)) return yield* failDecode("invalid_id")

    const traceId = yield* parseTraceIdHex(rawTraceId.value)
    const rawSpanId = fieldOf(raw, "spanId")

    if (Option.isNone(rawSpanId) || !Predicate.isString(rawSpanId.value)) return yield* failDecode("invalid_id")

    const spanId = yield* parseSpanIdHex(rawSpanId.value)
    const rawParentSpanId = fieldOf(raw, "parentSpanId")

    const parentSpanId = Option.isNone(rawParentSpanId)
      ? Option.none()
      : Predicate.isString(rawParentSpanId.value)
      ? yield* parseParentSpanIdHex(rawParentSpanId.value)
      : yield* failDecode("invalid_id")

    const name = yield* readJsonStringOrEmpty(raw, "name")
    const kindOption = yield* Result.transposeMapOption(fieldOf(raw, "kind"), decodeJsonSpanKind)
    const kind = Option.getOrElse(kindOption, () => 0)

    const startTimeUnixNano = yield* Result.transposeMapOption(
      fieldOf(raw, "startTimeUnixNano"),
      decodeJsonUint64
    )

    const endTimeUnixNano = yield* Result.transposeMapOption(
      fieldOf(raw, "endTimeUnixNano"),
      decodeJsonUint64
    )

    const rawAttributes = yield* readJsonSequence(raw, "attributes")
    const attributes = yield* decodeJsonKeyValues(rawAttributes, 0)
    const rawEvents = yield* readJsonSequence(raw, "events")
    const events: Array<Event> = []

    for (const rawEvent of rawEvents) {
      events.push(yield* decodeJsonEvent(rawEvent))
    }

    const status = yield* Result.transposeMapOption(fieldOf(raw, "status"), decodeJsonStatus)

    return Wire.compact<Span>({
      traceId,
      spanId,
      parentSpanId: Option.getOrUndefined(parentSpanId),
      name,
      kind,
      startTimeUnixNano: Option.getOrUndefined(startTimeUnixNano),
      endTimeUnixNano: Option.getOrUndefined(endTimeUnixNano),
      attributes,
      events,
      status: Option.getOrUndefined(status)
    })
  })

const decodeJsonScopeSpans = (raw: Schema.Json): Result.Result<ScopeSpans, DecodeError> =>
  Result.gen(function*() {
    if (!Wire.isJsonObject(raw)) return yield* failDecode("invalid_json")

    const scope = yield* Result.transposeMapOption(fieldOf(raw, "scope"), decodeJsonScope)
    const rawSpans = yield* readJsonSequence(raw, "spans")
    const spans: Array<Span> = []

    for (const rawSpan of rawSpans) {
      spans.push(yield* decodeJsonSpan(rawSpan))
    }

    return Wire.compact<ScopeSpans>({
      scope: Option.getOrUndefined(scope),
      spans
    })
  })

const decodeJsonResourceSpans = (raw: Schema.Json): Result.Result<ResourceSpans, DecodeError> =>
  Result.gen(function*() {
    if (!Wire.isJsonObject(raw)) return yield* failDecode("invalid_json")

    const resource = yield* Result.transposeMapOption(fieldOf(raw, "resource"), decodeJsonResource)
    const rawScopeSpans = yield* readJsonSequence(raw, "scopeSpans")
    const scopeSpans: Array<ScopeSpans> = []

    for (const rawScopeSpan of rawScopeSpans) {
      scopeSpans.push(yield* decodeJsonScopeSpans(rawScopeSpan))
    }

    return Wire.compact<ResourceSpans>({
      resource: Option.getOrUndefined(resource),
      scopeSpans
    })
  })

export const decodeJson = (raw: unknown): Result.Result<ExportTraces, DecodeError> =>
  Result.gen(function*() {
    const root = yield* Result.fromOption(decodeJsonRoot(raw), () => new DecodeError({ reason: "invalid_json" }))
    const rawResourceSpans = yield* readJsonSequence(root, "resourceSpans")
    const resourceSpans: Array<ResourceSpans> = []

    for (const item of rawResourceSpans) {
      resourceSpans.push(yield* decodeJsonResourceSpans(item))
    }

    return { resourceSpans }
  })

const pushVarint64 = (target: Array<number>, value: bigint): void => {
  let remaining = BigInt.asUintN(64, value)

  while (remaining >= 0x80n) {
    target.push(Number((remaining & 0x7fn) | 0x80n))
    remaining >>= 7n
  }

  target.push(Number(remaining))
}

export const encodeResponseProtobuf = (response: ExportReceipt): Uint8Array =>
  Option.match(Option.fromUndefinedOr(response.partialSuccess), {
    onNone: () => new Uint8Array(0),
    onSome: (partial) => {
      const inner: Array<number> = []

      if (partial.rejectedSpans !== 0) {
        inner.push(0x08)
        pushVarint64(inner, BigInt(partial.rejectedSpans))
      }

      const errorMessage = Option.fromUndefinedOr(partial.errorMessage)

      if (Option.isSome(errorMessage) && errorMessage.value.length > 0) {
        const messageBytes = encodeUtf8(errorMessage.value)
        inner.push(0x12)
        pushVarint64(inner, BigInt(messageBytes.byteLength))

        for (const byte of messageBytes) inner.push(byte)
      }

      const outer: Array<number> = [0x0a]
      pushVarint64(outer, BigInt(inner.length))

      for (const byte of inner) outer.push(byte)

      return new Uint8Array(outer)
    }
  })

export const encodeResponseJson = (response: ExportReceipt): Schema.JsonObject =>
  Option.match(Option.fromUndefinedOr(response.partialSuccess), {
    onNone: (): Schema.JsonObject => ({}),
    onSome: (partial): Schema.JsonObject => ({
      partialSuccess: Option.match(
        Option.filter(Option.fromUndefinedOr(partial.errorMessage), (msg) => msg.length > 0),
        {
          onNone: (): Schema.JsonObject => ({ rejectedSpans: String(partial.rejectedSpans) }),
          onSome: (errorMessage): Schema.JsonObject => ({
            rejectedSpans: String(partial.rejectedSpans),
            errorMessage
          })
        }
      )
    })
  })

const anyValueToJson = (value: AnyValue): Schema.Json =>
  Match.valueTags(value, {
    String: ({ value: s }) => s,
    Bool: ({ value: b }) => b,
    Int: ({ value: n }) => {
      const asNum = Number(n)

      return Number.isSafeInteger(asNum) ? asNum : n.toString()
    },
    Double: ({ value: n }) => Number.isFinite(n) ? n : null,
    Array: ({ values }) => values.map(anyValueToJson),
    KvList: ({ values }) => Object.fromEntries(values.map(({ key, value: v }) => [key, anyValueToJson(v)])),
    Bytes: ({ value: b }) => b
  })

export const attributesAsJson = (attributes: ReadonlyArray<KeyValue>): Schema.JsonObject =>
  Object.fromEntries(attributes.map(({ key, value }) => [key, anyValueToJson(value)]))

import { describe, expect, it } from "@effect/vitest"
import { Otlp } from "@measuredintelligence/ingest-core"
import { Data, Option, Result, Schema } from "effect"

const AnyValue = Data.taggedEnum<Otlp.AnyValue>()

const encoder = new TextEncoder()

const decoder = new TextDecoder("utf-8", { fatal: true })

const encodeVarint = (value: bigint): Array<number> => {
  const bytes: Array<number> = []
  let n = BigInt.asUintN(64, value)

  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n))
    n >>= 7n
  }

  bytes.push(Number(n))

  return bytes
}

const encodeTag = (fieldNumber: number, wireType: number): Array<number> =>
  encodeVarint(BigInt((fieldNumber << 3) | wireType))

const concat = (chunks: ReadonlyArray<ReadonlyArray<number> | Uint8Array>): Uint8Array => {
  let total = 0

  for (const chunk of chunks) total += chunk.length

  const out = new Uint8Array(total)
  let offset = 0

  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }

  return out
}

const fieldVarint = (fieldNumber: number, value: bigint): Uint8Array =>
  concat([encodeTag(fieldNumber, 0), encodeVarint(value)])

const fieldFixed64 = (fieldNumber: number, value: bigint): Uint8Array => {
  const buf = new Uint8Array(8)
  new DataView(buf.buffer).setBigUint64(0, value, true)

  return concat([encodeTag(fieldNumber, 1), buf])
}

const fieldDouble = (fieldNumber: number, value: number): Uint8Array => {
  const buf = new Uint8Array(8)
  new DataView(buf.buffer).setFloat64(0, value, true)

  return concat([encodeTag(fieldNumber, 1), buf])
}

const fieldFixed32 = (fieldNumber: number, value: number): Uint8Array => {
  const buf = new Uint8Array(4)
  new DataView(buf.buffer).setUint32(0, value, true)

  return concat([encodeTag(fieldNumber, 5), buf])
}

const fieldBytes = (fieldNumber: number, payload: Uint8Array): Uint8Array =>
  concat([encodeTag(fieldNumber, 2), encodeVarint(BigInt(payload.byteLength)), payload])

const fieldString = (fieldNumber: number, text: string): Uint8Array => fieldBytes(fieldNumber, encoder.encode(text))

const kvBytes = (key: string, valueMsg: Uint8Array): Uint8Array =>
  concat([fieldString(1, key), fieldBytes(2, valueMsg)])

const hexToBytes = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2)

  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }

  return out
}

const TRACE_HEX = "0123456789abcdef0123456789abcdef"

const SPAN_HEX = "1122334455667788"

const PARENT_HEX = "8877665544332211"

const wrapSingleSpan = (spanMsg: Uint8Array): Uint8Array => fieldBytes(1, fieldBytes(2, fieldBytes(2, spanMsg)))

const expectSuccess = (result: Result.Result<Otlp.ExportTraces, Otlp.DecodeError>): Otlp.ExportTraces => {
  expect(Result.isSuccess(result)).toBe(true)

  return Result.getOrThrow(result)
}

const expectFailureReason = (
  result: Result.Result<Otlp.ExportTraces, Otlp.DecodeError>,
  reason: Otlp.DecodeReason
): void => {
  expect(Result.isFailure(result)).toBe(true)

  if (Result.isFailure(result)) {
    expect(result.failure.reason).toBe(reason)
  }
}

const readVarintFrom = (buf: Uint8Array, start: number): readonly [bigint, number] => {
  let val = 0n
  let shift = 0n
  let pos = start

  while (pos < buf.length) {
    const b = buf[pos]!
    pos += 1
    val |= BigInt(b & 0x7f) << shift

    if ((b & 0x80) === 0) return [val, pos] as const

    shift += 7n
  }

  throw new Error("truncated varint")
}

const nestPbArray = (levels: number): Uint8Array => {
  let current = fieldString(1, "leaf")

  for (let i = 0; i < levels; i += 1) {
    current = fieldBytes(5, fieldBytes(1, current))
  }

  return wrapSingleSpan(concat([
    fieldBytes(1, hexToBytes(TRACE_HEX)),
    fieldBytes(2, hexToBytes(SPAN_HEX)),
    fieldBytes(9, kvBytes("deep", current))
  ]))
}

const nestPbKvList = (levels: number): Uint8Array => {
  let current = fieldString(1, "leaf")

  for (let i = 0; i < levels; i += 1) {
    current = fieldBytes(6, fieldBytes(1, kvBytes("k", current)))
  }

  return wrapSingleSpan(concat([
    fieldBytes(1, hexToBytes(TRACE_HEX)),
    fieldBytes(2, hexToBytes(SPAN_HEX)),
    fieldBytes(9, kvBytes("deep", current))
  ]))
}

const withJsonSpan = (span: Schema.JsonObject): Schema.JsonObject => ({
  resourceSpans: [{ scopeSpans: [{ spans: [span] }] }]
})

const withJsonTime = (startTimeUnixNano: Schema.Json): Schema.JsonObject =>
  withJsonSpan({ traceId: TRACE_HEX, spanId: SPAN_HEX, startTimeUnixNano })

const withJsonAttr = (value: Schema.Json): Schema.JsonObject =>
  withJsonSpan({ traceId: TRACE_HEX, spanId: SPAN_HEX, attributes: [{ key: "k", value }] })

const nestJsonArray = (levels: number): Schema.JsonObject => {
  let current: Schema.JsonObject = { stringValue: "leaf" }

  for (let i = 0; i < levels; i += 1) {
    current = { arrayValue: { values: [current] } }
  }

  return withJsonAttr(current)
}

const nestJsonKvList = (levels: number): Schema.JsonObject => {
  let current: Schema.JsonObject = { stringValue: "leaf" }

  for (let i = 0; i < levels; i += 1) {
    current = { kvlistValue: { values: [{ key: "k", value: current }] } }
  }

  return withJsonAttr(current)
}

const decodeExportResponsePb = (bytes: Uint8Array) => {
  let pos = 0
  let hasPartialSuccess = false
  let rejectedSpans = 0n
  let errorMessage = ""

  while (pos < bytes.length) {
    const [tag, afterTag] = readVarintFrom(bytes, pos)
    pos = afterTag
    const fieldNumber = Number(tag >> 3n)
    const wireType = Number(tag & 7n)
    expect(fieldNumber).toBe(1)
    expect(wireType).toBe(2)
    const [len, afterLen] = readVarintFrom(bytes, pos)
    const inner = bytes.subarray(afterLen, afterLen + Number(len))
    pos = afterLen + Number(len)
    hasPartialSuccess = true

    let innerPos = 0

    while (innerPos < inner.length) {
      const [innerTag, afterInnerTag] = readVarintFrom(inner, innerPos)
      innerPos = afterInnerTag
      const innerField = Number(innerTag >> 3n)
      const innerWire = Number(innerTag & 7n)

      if (innerField === 1) {
        expect(innerWire).toBe(0)
        const [v, next] = readVarintFrom(inner, innerPos)
        rejectedSpans = BigInt.asIntN(64, v)
        innerPos = next
      } else if (innerField === 2) {
        expect(innerWire).toBe(2)
        const [msgLen, afterMsgLen] = readVarintFrom(inner, innerPos)
        errorMessage = decoder.decode(inner.subarray(afterMsgLen, afterMsgLen + Number(msgLen)))
        innerPos = afterMsgLen + Number(msgLen)
      } else {
        throw new Error(`unexpected field ${innerField}`)
      }
    }
  }

  return { hasPartialSuccess, rejectedSpans, errorMessage }
}

describe("Otlp.decodeProtobuf", () => {
  it("decodes an empty request", () => {
    const decoded = expectSuccess(Otlp.decodeProtobuf(new Uint8Array(0)))
    expect(decoded).toEqual({ resourceSpans: [] })
  })

  it("decodes full OTLP trace hierarchy with every AnyValue type, timestamps, events, and status", () => {
    const bigPositiveInt = 9223372036854775807n
    const bigNegativeInt = -9223372036854775808n
    const startNano = 1735689600123456789n
    const endNano = 18446744073709551615n
    const eventNano = 1735689600555666777n

    const nestedArrayMsg = concat([
      fieldBytes(1, fieldString(1, "item")),
      fieldBytes(1, new Uint8Array(0)),
      fieldBytes(1, fieldVarint(3, -7n))
    ])

    const nestedKvListMsg = concat([
      fieldBytes(1, kvBytes("inner.key", fieldVarint(2, 1n))),
      fieldBytes(1, fieldString(1, "dropped.unset"))
    ])

    const resourceMsg = concat([
      fieldBytes(1, kvBytes("service.name", fieldString(1, "eval-runner"))),
      fieldBytes(1, kvBytes("empty.str", fieldString(1, ""))),
      fieldBytes(1, kvBytes("utf8", fieldString(1, "héllo 🚀"))),
      fieldBytes(1, kvBytes("flag.true", fieldVarint(2, 1n))),
      fieldBytes(1, kvBytes("flag.false", fieldVarint(2, 0n))),
      fieldBytes(1, kvBytes("int.max", fieldVarint(3, bigPositiveInt))),
      fieldBytes(1, kvBytes("int.min", fieldVarint(3, bigNegativeInt))),
      fieldBytes(1, kvBytes("int.neg", fieldVarint(3, -42n))),
      fieldBytes(1, kvBytes("double.val", fieldDouble(4, 12.75))),
      fieldBytes(1, kvBytes("double.nan", fieldDouble(4, Number.NaN))),
      fieldBytes(1, kvBytes("double.inf", fieldDouble(4, Number.POSITIVE_INFINITY))),
      fieldBytes(1, kvBytes("double.ninf", fieldDouble(4, Number.NEGATIVE_INFINITY))),
      fieldBytes(1, kvBytes("arr", fieldBytes(5, nestedArrayMsg))),
      fieldBytes(1, kvBytes("kv", fieldBytes(6, nestedKvListMsg))),
      fieldBytes(1, kvBytes("raw", fieldBytes(7, new Uint8Array([0x00, 0xff, 0x10, 0xab])))),
      fieldBytes(1, kvBytes("raw.empty", fieldBytes(7, new Uint8Array(0)))),
      fieldBytes(1, fieldString(1, "unset.no.value")),
      fieldBytes(1, kvBytes("unset.empty.any", new Uint8Array(0)))
    ])

    const scopeMsg = concat([
      fieldString(1, "my.tracer"),
      fieldString(2, "1.2.3"),
      fieldBytes(3, kvBytes("scope.k", fieldString(1, "scope.v")))
    ])

    const eventMsg = concat([
      fieldFixed64(1, eventNano),
      fieldString(2, "gen_ai.content.prompt"),
      fieldBytes(3, kvBytes("role", fieldString(1, "user")))
    ])

    const eventNoTimeMsg = fieldString(2, "note")

    const statusMsg = concat([
      fieldVarint(1, 2n),
      fieldString(2, "upstream timeout"),
      fieldVarint(3, 2n)
    ])

    const spanMsg = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldString(3, "rojo=00f067aa0ba902b7"),
      fieldBytes(4, hexToBytes(PARENT_HEX)),
      fieldString(5, "chat gpt-4o"),
      fieldVarint(6, 3n),
      fieldFixed64(7, startNano),
      fieldFixed64(8, endNano),
      fieldBytes(9, kvBytes("gen_ai.system", fieldString(1, "openai"))),
      fieldVarint(10, 0n),
      fieldBytes(11, eventMsg),
      fieldBytes(11, eventNoTimeMsg),
      fieldBytes(15, statusMsg)
    ])

    const rootSpanMsg = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(PARENT_HEX)),
      fieldBytes(4, new Uint8Array(8)),
      fieldString(5, "root"),
      fieldBytes(15, fieldVarint(3, 1n))
    ])

    const scopeSpansWithScope = concat([
      fieldBytes(1, scopeMsg),
      fieldBytes(2, spanMsg)
    ])

    const scopeSpansNoVersion = concat([
      fieldBytes(1, fieldString(1, "bare.tracer")),
      fieldBytes(2, rootSpanMsg)
    ])

    const requestBytes = fieldBytes(
      1,
      concat([
        fieldBytes(1, resourceMsg),
        fieldBytes(2, scopeSpansWithScope),
        fieldBytes(2, scopeSpansNoVersion),
        fieldString(3, "https://opentelemetry.io/schemas/1.21.0")
      ])
    )

    const decoded = expectSuccess(Otlp.decodeProtobuf(requestBytes))
    expect(decoded.resourceSpans).toHaveLength(1)

    const rs = decoded.resourceSpans[0]!
    expect(rs.resource?.attributes).toEqual([
      { key: "service.name", value: AnyValue.String({ value: "eval-runner" }) },
      { key: "empty.str", value: AnyValue.String({ value: "" }) },
      { key: "utf8", value: AnyValue.String({ value: "héllo 🚀" }) },
      { key: "flag.true", value: AnyValue.Bool({ value: true }) },
      { key: "flag.false", value: AnyValue.Bool({ value: false }) },
      { key: "int.max", value: AnyValue.Int({ value: bigPositiveInt }) },
      { key: "int.min", value: AnyValue.Int({ value: bigNegativeInt }) },
      { key: "int.neg", value: AnyValue.Int({ value: -42n }) },
      { key: "double.val", value: AnyValue.Double({ value: 12.75 }) },
      { key: "double.nan", value: AnyValue.Double({ value: Number.NaN }) },
      { key: "double.inf", value: AnyValue.Double({ value: Number.POSITIVE_INFINITY }) },
      { key: "double.ninf", value: AnyValue.Double({ value: Number.NEGATIVE_INFINITY }) },
      {
        key: "arr",
        value: AnyValue.Array({
          values: [
            AnyValue.String({ value: "item" }),
            AnyValue.Int({ value: -7n })
          ]
        })
      },
      {
        key: "kv",
        value: AnyValue.KvList({
          values: [{ key: "inner.key", value: AnyValue.Bool({ value: true }) }]
        })
      },
      { key: "raw", value: AnyValue.Bytes({ value: "AP8Qqw==" }) },
      { key: "raw.empty", value: AnyValue.Bytes({ value: "" }) }
    ])

    expect(rs.scopeSpans).toHaveLength(2)

    const firstScopeSpans = rs.scopeSpans[0]!
    expect(firstScopeSpans.scope).toEqual({
      name: "my.tracer",
      version: "1.2.3",
      attributes: [{ key: "scope.k", value: AnyValue.String({ value: "scope.v" }) }]
    })

    const span = firstScopeSpans.spans[0]!
    expect(span).toEqual({
      traceId: Otlp.TraceId.make(TRACE_HEX),
      spanId: Otlp.SpanId.make(SPAN_HEX),
      parentSpanId: Otlp.SpanId.make(PARENT_HEX),
      name: "chat gpt-4o",
      kind: 3,
      startTimeUnixNano: startNano,
      endTimeUnixNano: endNano,
      attributes: [{ key: "gen_ai.system", value: AnyValue.String({ value: "openai" }) }],
      events: [
        {
          name: "gen_ai.content.prompt",
          timeUnixNano: eventNano,
          attributes: [{ key: "role", value: AnyValue.String({ value: "user" }) }]
        },
        {
          name: "note",
          attributes: []
        }
      ],
      status: {
        code: "error",
        message: "upstream timeout"
      }
    })

    expect(Object.hasOwn(span.events[1]!, "timeUnixNano")).toBe(false)

    const secondScopeSpans = rs.scopeSpans[1]!
    expect(secondScopeSpans.scope).toEqual({ name: "bare.tracer", attributes: [] })
    expect(Object.hasOwn(secondScopeSpans.scope!, "version")).toBe(false)

    const rootSpan = secondScopeSpans.spans[0]!
    expect(Object.hasOwn(rootSpan, "parentSpanId")).toBe(false)
    expect(Object.hasOwn(rootSpan, "startTimeUnixNano")).toBe(false)
    expect(Object.hasOwn(rootSpan, "endTimeUnixNano")).toBe(false)
    expect(rootSpan.status).toEqual({ code: "ok" })
    expect(Object.hasOwn(rootSpan.status!, "message")).toBe(false)
  })

  it("ignores reserved Status field 1 even when field 3 is absent", () => {
    const spanMsg = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldBytes(15, concat([fieldVarint(1, 2n), fieldString(2, "legacy")]))
    ])

    const decoded = expectSuccess(Otlp.decodeProtobuf(wrapSingleSpan(spanMsg)))
    expect(decoded.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.status).toEqual({
      code: "unset",
      message: "legacy"
    })
  })

  it("respects Uint8Array byteOffset when reading fixed64 and double fields", () => {
    const spanMsg = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldFixed64(7, 1700000000000000123n),
      fieldBytes(9, kvBytes("score", fieldDouble(4, 0.875)))
    ])

    const payload = wrapSingleSpan(spanMsg)
    const padded = concat([new Uint8Array([0xde, 0xad, 0xbe]), payload, new Uint8Array([0xef])])
    const view = padded.subarray(3, 3 + payload.byteLength)

    const decoded = expectSuccess(Otlp.decodeProtobuf(view))
    const span = decoded.resourceSpans[0]!.scopeSpans[0]!.spans[0]!
    expect(span.startTimeUnixNano).toBe(1700000000000000123n)
    expect(span.attributes).toEqual([{ key: "score", value: AnyValue.Double({ value: 0.875 }) }])
  })

  it("skips unknown fields of wire types 0, 1, 2, and 5 cleanly", () => {
    const spanMsg = concat([
      fieldVarint(99, 123456789n),
      fieldFixed64(100, 0xdeadbeefcafebaben),
      fieldString(101, "unknown string"),
      fieldFixed32(102, 0x12345678),
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldString(5, "ok-span")
    ])

    const request = concat([
      fieldVarint(50, 1n),
      fieldFixed64(51, 2n),
      fieldBytes(52, new Uint8Array([1, 2, 3])),
      fieldFixed32(53, 4),
      wrapSingleSpan(spanMsg)
    ])

    const decoded = expectSuccess(Otlp.decodeProtobuf(request))
    expect(decoded.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.name).toBe("ok-span")
  })

  it("merges repeated singular submessages for Resource, Scope, and Status", () => {
    const spanMsg = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldBytes(15, fieldVarint(3, 2n)),
      fieldBytes(15, fieldString(2, "failed"))
    ])

    const scopeSpansMsg = concat([
      fieldBytes(1, fieldString(1, "lib")),
      fieldBytes(1, fieldString(2, "2.0")),
      fieldBytes(2, spanMsg)
    ])

    const resourceSpansMsg = concat([
      fieldBytes(1, fieldBytes(1, kvBytes("a", fieldString(1, "1")))),
      fieldBytes(1, fieldBytes(1, kvBytes("b", fieldString(1, "2")))),
      fieldBytes(2, scopeSpansMsg)
    ])

    const decoded = expectSuccess(Otlp.decodeProtobuf(fieldBytes(1, resourceSpansMsg)))
    const rs = decoded.resourceSpans[0]!
    expect(rs.resource?.attributes).toEqual([
      { key: "a", value: AnyValue.String({ value: "1" }) },
      { key: "b", value: AnyValue.String({ value: "2" }) }
    ])
    expect(rs.scopeSpans[0]!.scope).toEqual({ name: "lib", version: "2.0", attributes: [] })
    expect(rs.scopeSpans[0]!.spans[0]!.status).toEqual({ code: "error", message: "failed" })
  })

  it("merges repeated AnyValue array and kvlist submessages and decodes 32-bit signed status code varints", () => {
    const mergedArrVal = concat([
      fieldBytes(5, fieldBytes(1, fieldString(1, "first"))),
      fieldBytes(5, fieldBytes(1, fieldString(1, "second")))
    ])

    const mergedKvVal = concat([
      fieldBytes(6, fieldBytes(1, kvBytes("k1", fieldString(1, "v1")))),
      fieldBytes(6, fieldBytes(1, kvBytes("k2", fieldString(1, "v2"))))
    ])

    const spanMsg = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldBytes(9, kvBytes("arr", mergedArrVal)),
      fieldBytes(9, kvBytes("kv", mergedKvVal))
    ])

    const decoded = expectSuccess(Otlp.decodeProtobuf(wrapSingleSpan(spanMsg)))
    expect(decoded.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.attributes).toEqual([
      {
        key: "arr",
        value: AnyValue.Array({
          values: [AnyValue.String({ value: "first" }), AnyValue.String({ value: "second" })]
        })
      },
      {
        key: "kv",
        value: AnyValue.KvList({
          values: [
            { key: "k1", value: AnyValue.String({ value: "v1" }) },
            { key: "k2", value: AnyValue.String({ value: "v2" }) }
          ]
        })
      }
    ])

    const negStatusSpan = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldBytes(15, fieldVarint(3, -1n))
    ])

    const decodedNeg = expectSuccess(Otlp.decodeProtobuf(wrapSingleSpan(negStatusSpan)))
    expect(decodedNeg.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.status).toEqual({ code: "unset" })

    const truncatedErrorStatusSpan = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldBytes(15, fieldVarint(3, (1n << 32n) + 2n))
    ])

    const decodedTruncated = expectSuccess(Otlp.decodeProtobuf(wrapSingleSpan(truncatedErrorStatusSpan)))
    expect(decodedTruncated.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.status).toEqual({ code: "error" })
  })

  it("omits parentSpanId when 0 bytes or all-zero 8 bytes", () => {
    const emptyParent = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldBytes(4, new Uint8Array(0))
    ])

    const zeroParent = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldBytes(4, new Uint8Array(8))
    ])

    const decoded = expectSuccess(Otlp.decodeProtobuf(
      fieldBytes(1, fieldBytes(2, concat([fieldBytes(2, emptyParent), fieldBytes(2, zeroParent)])))
    ))

    const spans = decoded.resourceSpans[0]!.scopeSpans[0]!.spans
    expect(Object.hasOwn(spans[0]!, "parentSpanId")).toBe(false)
    expect(Object.hasOwn(spans[1]!, "parentSpanId")).toBe(false)
  })

  it("rejects invalid trace_id, span_id, and parent_span_id with invalid_id", () => {
    const missingTraceId = fieldBytes(2, hexToBytes(SPAN_HEX))
    expectFailureReason(Otlp.decodeProtobuf(wrapSingleSpan(missingTraceId)), "invalid_id")

    const shortTraceId = concat([fieldBytes(1, new Uint8Array(15).fill(1)), fieldBytes(2, hexToBytes(SPAN_HEX))])
    expectFailureReason(Otlp.decodeProtobuf(wrapSingleSpan(shortTraceId)), "invalid_id")

    const zeroTraceId = concat([fieldBytes(1, new Uint8Array(16)), fieldBytes(2, hexToBytes(SPAN_HEX))])
    expectFailureReason(Otlp.decodeProtobuf(wrapSingleSpan(zeroTraceId)), "invalid_id")

    const missingSpanId = fieldBytes(1, hexToBytes(TRACE_HEX))
    expectFailureReason(Otlp.decodeProtobuf(wrapSingleSpan(missingSpanId)), "invalid_id")

    const shortSpanId = concat([fieldBytes(1, hexToBytes(TRACE_HEX)), fieldBytes(2, new Uint8Array(7).fill(1))])
    expectFailureReason(Otlp.decodeProtobuf(wrapSingleSpan(shortSpanId)), "invalid_id")

    const zeroSpanId = concat([fieldBytes(1, hexToBytes(TRACE_HEX)), fieldBytes(2, new Uint8Array(8))])
    expectFailureReason(Otlp.decodeProtobuf(wrapSingleSpan(zeroSpanId)), "invalid_id")

    const badParentSpanId = concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldBytes(4, new Uint8Array(4).fill(1))
    ])

    expectFailureReason(Otlp.decodeProtobuf(wrapSingleSpan(badParentSpanId)), "invalid_id")
  })

  it("rejects truncated, corrupt, wrong-wire-type, invalid-UTF-8, and unsupported-wire-type protobufs", () => {
    expectFailureReason(Otlp.decodeProtobuf(new Uint8Array([0x80])), "invalid_protobuf")

    expectFailureReason(
      Otlp.decodeProtobuf(new Uint8Array([0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x02])),
      "invalid_protobuf"
    )

    expectFailureReason(Otlp.decodeProtobuf(new Uint8Array([0x00])), "invalid_protobuf")

    expectFailureReason(Otlp.decodeProtobuf(new Uint8Array([0x0a, 0x10, 0x01, 0x02])), "invalid_protobuf")

    expectFailureReason(Otlp.decodeProtobuf(new Uint8Array([0x0b])), "invalid_protobuf")

    expectFailureReason(Otlp.decodeProtobuf(new Uint8Array([0x0c])), "invalid_protobuf")

    expectFailureReason(Otlp.decodeProtobuf(new Uint8Array([0x0e])), "invalid_protobuf")

    expectFailureReason(Otlp.decodeProtobuf(new Uint8Array([0x0f])), "invalid_protobuf")

    expectFailureReason(Otlp.decodeProtobuf(new Uint8Array([0x09, 0x01, 0x02, 0x03])), "invalid_protobuf")

    expectFailureReason(Otlp.decodeProtobuf(new Uint8Array([0x0d, 0x01, 0x02])), "invalid_protobuf")

    const wrongWireType = wrapSingleSpan(concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldVarint(5, 1n)
    ]))

    expectFailureReason(Otlp.decodeProtobuf(wrongWireType), "invalid_protobuf")

    const truncatedFixed64 = wrapSingleSpan(concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      concat([encodeTag(7, 1), new Uint8Array([1, 2, 3, 4])])
    ]))

    expectFailureReason(Otlp.decodeProtobuf(truncatedFixed64), "invalid_protobuf")

    const invalidUtf8 = wrapSingleSpan(concat([
      fieldBytes(1, hexToBytes(TRACE_HEX)),
      fieldBytes(2, hexToBytes(SPAN_HEX)),
      fieldBytes(5, new Uint8Array([0xff, 0xfe]))
    ]))

    expectFailureReason(Otlp.decodeProtobuf(invalidUtf8), "invalid_protobuf")
  })

  it("enforces max recursion depth of 32 for nested AnyValue structures", () => {
    expectSuccess(Otlp.decodeProtobuf(nestPbArray(32)))
    expectFailureReason(Otlp.decodeProtobuf(nestPbArray(33)), "invalid_protobuf")
    expectSuccess(Otlp.decodeProtobuf(nestPbKvList(32)))
    expectFailureReason(Otlp.decodeProtobuf(nestPbKvList(33)), "invalid_protobuf")
  })
})

describe("Otlp.decodeJson", () => {
  it("decodes empty JSON payloads", () => {
    expect(expectSuccess(Otlp.decodeJson({}))).toEqual({ resourceSpans: [] })
    expect(expectSuccess(Otlp.decodeJson({ resourceSpans: [] }))).toEqual({ resourceSpans: [] })
    expect(expectSuccess(Otlp.decodeJson({ resourceSpans: null }))).toEqual({ resourceSpans: [] })
  })

  it("decodes full OTLP/HTTP JSON with normalized IDs, timestamps, enum strings, and all AnyValue types", () => {
    const payload = {
      resourceSpans: [
        {
          schemaUrl: "https://opentelemetry.io/schemas/1.21.0",
          resource: {
            attributes: [
              { key: "str", value: { stringValue: "hello" } },
              { key: "empty", value: { stringValue: "" } },
              { key: "bool.t", value: { boolValue: true } },
              { key: "bool.f", value: { boolValue: false } },
              { key: "int.str", value: { intValue: "9223372036854775807" } },
              { key: "int.neg", value: { intValue: "-9223372036854775808" } },
              { key: "int.num", value: { intValue: -42 } },
              { key: "dbl.num", value: { doubleValue: 2.5 } },
              { key: "dbl.nan", value: { doubleValue: "NaN" } },
              { key: "dbl.inf", value: { doubleValue: "Infinity" } },
              { key: "dbl.ninf", value: { doubleValue: "-Infinity" } },
              {
                key: "arr",
                value: {
                  arrayValue: {
                    values: [{ stringValue: "a" }, {}, { intValue: "10" }]
                  }
                }
              },
              {
                key: "kv",
                value: {
                  kvlistValue: {
                    values: [
                      { key: "nested", value: { boolValue: true } },
                      { key: "dropped", value: {} }
                    ]
                  }
                }
              },
              { key: "bytes", value: { bytesValue: "AP8Qqw==" } },
              { key: "bytes.empty", value: { bytesValue: "" } },
              { key: "unset.empty", value: {} },
              { key: "unset.null", value: null },
              { key: "unset.missing" }
            ]
          },
          scopeSpans: [
            {
              scope: {
                name: "sdk",
                version: "0.9.0",
                attributes: [{ key: "s", value: { stringValue: "v" } }]
              },
              spans: [
                {
                  traceId: TRACE_HEX.toUpperCase(),
                  spanId: SPAN_HEX.toUpperCase(),
                  parentSpanId: PARENT_HEX.toUpperCase(),
                  name: "completion",
                  kind: "SPAN_KIND_CLIENT",
                  startTimeUnixNano: "1735689600123456789",
                  endTimeUnixNano: 1735689601000000,
                  attributes: [{ key: "model", value: { stringValue: "gpt-4o" } }],
                  events: [
                    {
                      name: "token",
                      timeUnixNano: "18446744073709551615",
                      attributes: [{ key: "n", value: { intValue: 1 } }]
                    }
                  ],
                  status: {
                    code: "STATUS_CODE_ERROR",
                    message: "boom"
                  }
                },
                {
                  traceId: TRACE_HEX,
                  spanId: PARENT_HEX,
                  parentSpanId: "0000000000000000",
                  name: "root",
                  kind: 1,
                  status: { code: 1 }
                },
                {
                  traceId: TRACE_HEX,
                  spanId: "abcdef0123456789",
                  parentSpanId: "",
                  name: "unset-status",
                  status: { code: "STATUS_CODE_UNSET" }
                }
              ]
            }
          ]
        }
      ]
    }

    const decoded = expectSuccess(Otlp.decodeJson(payload))
    const rs = decoded.resourceSpans[0]!

    expect(rs.resource?.attributes).toEqual([
      { key: "str", value: AnyValue.String({ value: "hello" }) },
      { key: "empty", value: AnyValue.String({ value: "" }) },
      { key: "bool.t", value: AnyValue.Bool({ value: true }) },
      { key: "bool.f", value: AnyValue.Bool({ value: false }) },
      { key: "int.str", value: AnyValue.Int({ value: 9223372036854775807n }) },
      { key: "int.neg", value: AnyValue.Int({ value: -9223372036854775808n }) },
      { key: "int.num", value: AnyValue.Int({ value: -42n }) },
      { key: "dbl.num", value: AnyValue.Double({ value: 2.5 }) },
      { key: "dbl.nan", value: AnyValue.Double({ value: Number.NaN }) },
      { key: "dbl.inf", value: AnyValue.Double({ value: Number.POSITIVE_INFINITY }) },
      { key: "dbl.ninf", value: AnyValue.Double({ value: Number.NEGATIVE_INFINITY }) },
      {
        key: "arr",
        value: AnyValue.Array({
          values: [AnyValue.String({ value: "a" }), AnyValue.Int({ value: 10n })]
        })
      },
      {
        key: "kv",
        value: AnyValue.KvList({
          values: [{ key: "nested", value: AnyValue.Bool({ value: true }) }]
        })
      },
      { key: "bytes", value: AnyValue.Bytes({ value: "AP8Qqw==" }) },
      { key: "bytes.empty", value: AnyValue.Bytes({ value: "" }) }
    ])

    const spans = rs.scopeSpans[0]!.spans
    expect(spans[0]).toEqual({
      traceId: Otlp.TraceId.make(TRACE_HEX),
      spanId: Otlp.SpanId.make(SPAN_HEX),
      parentSpanId: Otlp.SpanId.make(PARENT_HEX),
      name: "completion",
      kind: 3,
      startTimeUnixNano: 1735689600123456789n,
      endTimeUnixNano: 1735689601000000n,
      attributes: [{ key: "model", value: AnyValue.String({ value: "gpt-4o" }) }],
      events: [
        {
          name: "token",
          timeUnixNano: 18446744073709551615n,
          attributes: [{ key: "n", value: AnyValue.Int({ value: 1n }) }]
        }
      ],
      status: { code: "error", message: "boom" }
    })

    expect(Object.hasOwn(spans[1]!, "parentSpanId")).toBe(false)
    expect(spans[1]!.status).toEqual({ code: "ok" })
    expect(Object.hasOwn(spans[2]!, "parentSpanId")).toBe(false)
    expect(spans[2]!.status).toEqual({ code: "unset" })
  })

  it("produces identical ExportTraces for equivalent Protobuf and JSON inputs", () => {
    const startNano = 1735689600987654321n
    const endNano = 1735689601987654321n

    const pb = fieldBytes(
      1,
      concat([
        fieldBytes(1, fieldBytes(1, kvBytes("service.name", fieldString(1, "parity")))),
        fieldBytes(
          2,
          concat([
            fieldBytes(1, concat([fieldString(1, "tracer"), fieldString(2, "1.0")])),
            fieldBytes(
              2,
              concat([
                fieldBytes(1, hexToBytes(TRACE_HEX)),
                fieldBytes(2, hexToBytes(SPAN_HEX)),
                fieldBytes(4, hexToBytes(PARENT_HEX)),
                fieldString(5, "op"),
                fieldVarint(6, 2n),
                fieldFixed64(7, startNano),
                fieldFixed64(8, endNano),
                fieldBytes(9, kvBytes("count", fieldVarint(3, -1234567890123456789n))),
                fieldBytes(9, kvBytes("bin", fieldBytes(7, new Uint8Array([0xfb, 0xff])))),
                fieldBytes(15, concat([fieldString(2, "ok-msg"), fieldVarint(3, 1n)]))
              ])
            )
          ])
        )
      ])
    )

    const json = {
      resourceSpans: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "parity" } }] },
          scopeSpans: [
            {
              scope: { name: "tracer", version: "1.0" },
              spans: [
                {
                  traceId: TRACE_HEX,
                  spanId: SPAN_HEX,
                  parentSpanId: PARENT_HEX,
                  name: "op",
                  kind: "SPAN_KIND_SERVER",
                  startTimeUnixNano: startNano.toString(),
                  endTimeUnixNano: endNano.toString(),
                  attributes: [
                    { key: "count", value: { intValue: "-1234567890123456789" } },
                    { key: "bin", value: { bytesValue: "-_8" } }
                  ],
                  status: { code: "STATUS_CODE_OK", message: "ok-msg" }
                }
              ]
            }
          ]
        }
      ]
    }

    const fromPb = expectSuccess(Otlp.decodeProtobuf(pb))
    const fromJson = expectSuccess(Otlp.decodeJson(json))
    expect(fromPb).toEqual(fromJson)
    expect(fromJson.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.attributes[1]).toEqual({
      key: "bin",
      value: AnyValue.Bytes({ value: "+/8=" })
    })
  })

  it("rejects invalid JSON IDs with invalid_id", () => {
    expectFailureReason(Otlp.decodeJson(withJsonSpan({ spanId: SPAN_HEX })), "invalid_id")
    expectFailureReason(Otlp.decodeJson(withJsonSpan({ traceId: "0".repeat(32), spanId: SPAN_HEX })), "invalid_id")
    expectFailureReason(Otlp.decodeJson(withJsonSpan({ traceId: "xyz", spanId: SPAN_HEX })), "invalid_id")
    expectFailureReason(Otlp.decodeJson(withJsonSpan({ traceId: 123, spanId: SPAN_HEX })), "invalid_id")
    expectFailureReason(Otlp.decodeJson(withJsonSpan({ traceId: TRACE_HEX })), "invalid_id")
    expectFailureReason(Otlp.decodeJson(withJsonSpan({ traceId: TRACE_HEX, spanId: "0".repeat(16) })), "invalid_id")
    expectFailureReason(Otlp.decodeJson(withJsonSpan({ traceId: TRACE_HEX, spanId: "1234" })), "invalid_id")
    expectFailureReason(
      Otlp.decodeJson(withJsonSpan({ traceId: TRACE_HEX, spanId: SPAN_HEX, parentSpanId: "deadbeef" })),
      "invalid_id"
    )
    expectFailureReason(
      Otlp.decodeJson(withJsonSpan({ traceId: TRACE_HEX, spanId: SPAN_HEX, parentSpanId: 42 })),
      "invalid_id"
    )

    expect(Option.isNone(Schema.decodeUnknownOption(Otlp.TraceId)("0".repeat(32)))).toBe(true)
    expect(Option.isNone(Schema.decodeUnknownOption(Otlp.SpanId)("0".repeat(16)))).toBe(true)
    expect(Option.isSome(Schema.decodeUnknownOption(Otlp.TraceId)(TRACE_HEX))).toBe(true)
    expect(Option.isSome(Schema.decodeUnknownOption(Otlp.SpanId)(SPAN_HEX))).toBe(true)
  })

  it("rejects invalid timestamps with invalid_timestamp", () => {
    expectFailureReason(Otlp.decodeJson(withJsonTime("not-a-number")), "invalid_timestamp")
    expectFailureReason(Otlp.decodeJson(withJsonTime("")), "invalid_timestamp")
    expectFailureReason(Otlp.decodeJson(withJsonTime("-1")), "invalid_timestamp")
    expectFailureReason(Otlp.decodeJson(withJsonTime("18446744073709551616")), "invalid_timestamp")
    expectFailureReason(Otlp.decodeJson(withJsonTime("9".repeat(1000))), "invalid_timestamp")
    expectFailureReason(Otlp.decodeJson(withJsonTime(-5)), "invalid_timestamp")
    expectFailureReason(Otlp.decodeJson(withJsonTime(1.5)), "invalid_timestamp")
    expectFailureReason(Otlp.decodeJson(withJsonTime(Number.MAX_SAFE_INTEGER + 1)), "invalid_timestamp")
    expectFailureReason(Otlp.decodeJson(withJsonTime(true)), "invalid_timestamp")

    const withEventTime = withJsonSpan({
      traceId: TRACE_HEX,
      spanId: SPAN_HEX,
      events: [{ name: "e", timeUnixNano: "bad" }]
    })

    expectFailureReason(Otlp.decodeJson(withEventTime), "invalid_timestamp")
  })

  it("rejects malformed JSON structures, invalid enums, invalid AnyValues, and excessive recursion", () => {
    expectFailureReason(Otlp.decodeJson(null), "invalid_json")
    expectFailureReason(Otlp.decodeJson([]), "invalid_json")
    expectFailureReason(Otlp.decodeJson("hello"), "invalid_json")
    expectFailureReason(Otlp.decodeJson({ resourceSpans: "nope" }), "invalid_json")

    expectFailureReason(Otlp.decodeJson(withJsonAttr({ stringValue: "a", intValue: "1" })), "invalid_json")
    expectFailureReason(Otlp.decodeJson(withJsonAttr({ intValue: "9223372036854775808" })), "invalid_json")
    expectFailureReason(Otlp.decodeJson(withJsonAttr({ intValue: "-9223372036854775809" })), "invalid_json")
    expectFailureReason(Otlp.decodeJson(withJsonAttr({ intValue: "1".repeat(1000) })), "invalid_json")
    expectFailureReason(Otlp.decodeJson(withJsonAttr({ intValue: 1.5 })), "invalid_json")
    expectFailureReason(Otlp.decodeJson(withJsonAttr({ doubleValue: "1.5" })), "invalid_json")
    expectFailureReason(Otlp.decodeJson(withJsonAttr({ bytesValue: "not!base64" })), "invalid_json")

    const negZeroKind = expectSuccess(
      Otlp.decodeJson(withJsonSpan({ traceId: TRACE_HEX, spanId: SPAN_HEX, kind: -0 }))
    )

    expect(Object.is(negZeroKind.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.kind, 0)).toBe(true)

    const badStatus = withJsonSpan({ traceId: TRACE_HEX, spanId: SPAN_HEX, status: { code: "NOPE" } })
    expectFailureReason(Otlp.decodeJson(badStatus), "invalid_json")

    const badKind = withJsonSpan({ traceId: TRACE_HEX, spanId: SPAN_HEX, kind: "SPAN_KIND_BOGUS" })
    expectFailureReason(Otlp.decodeJson(badKind), "invalid_json")

    expectSuccess(Otlp.decodeJson(nestJsonArray(32)))
    expectFailureReason(Otlp.decodeJson(nestJsonArray(33)), "invalid_json")
    expectSuccess(Otlp.decodeJson(nestJsonKvList(32)))
    expectFailureReason(Otlp.decodeJson(nestJsonKvList(33)), "invalid_json")
  })
})

describe("Otlp.encodeResponseProtobuf", () => {
  it("encodes empty bytes when partialSuccess is absent", () => {
    expect(Otlp.encodeResponseProtobuf({})).toEqual(new Uint8Array(0))
  })

  it("round-trips partialSuccess with rejectedSpans and UTF-8 errorMessage", () => {
    const zero = Otlp.encodeResponseProtobuf({ partialSuccess: { rejectedSpans: 0 } })
    expect(zero).toEqual(new Uint8Array([0x0a, 0x00]))
    expect(decodeExportResponsePb(zero)).toEqual({
      hasPartialSuccess: true,
      rejectedSpans: 0n,
      errorMessage: ""
    })

    const countOnly = Otlp.encodeResponseProtobuf({ partialSuccess: { rejectedSpans: 5 } })
    expect(decodeExportResponsePb(countOnly)).toEqual({
      hasPartialSuccess: true,
      rejectedSpans: 5n,
      errorMessage: ""
    })

    const full = Otlp.encodeResponseProtobuf({
      partialSuccess: { rejectedSpans: 300, errorMessage: "rate limited: 🚀" }
    })

    expect(decodeExportResponsePb(full)).toEqual({
      hasPartialSuccess: true,
      rejectedSpans: 300n,
      errorMessage: "rate limited: 🚀"
    })

    const warningOnly = Otlp.encodeResponseProtobuf({
      partialSuccess: { rejectedSpans: 0, errorMessage: "warn" }
    })

    expect(decodeExportResponsePb(warningOnly)).toEqual({
      hasPartialSuccess: true,
      rejectedSpans: 0n,
      errorMessage: "warn"
    })

    const emptyMessage = Otlp.encodeResponseProtobuf({
      partialSuccess: { rejectedSpans: 3, errorMessage: "" }
    })

    expect(emptyMessage).toEqual(Otlp.encodeResponseProtobuf({ partialSuccess: { rejectedSpans: 3 } }))

    const longMessage = "x".repeat(200)

    const longEncoded = Otlp.encodeResponseProtobuf({
      partialSuccess: { rejectedSpans: 1, errorMessage: longMessage }
    })

    expect(decodeExportResponsePb(longEncoded)).toEqual({
      hasPartialSuccess: true,
      rejectedSpans: 1n,
      errorMessage: longMessage
    })
  })
})

describe("Otlp.encodeResponseJson", () => {
  it("encodes empty object when partialSuccess is absent", () => {
    expect(Otlp.encodeResponseJson({})).toEqual({})
  })

  it("encodes partialSuccess with rejectedSpans as string and omits absent or empty errorMessage", () => {
    const withoutMessage = Otlp.encodeResponseJson({ partialSuccess: { rejectedSpans: 42 } })
    expect(withoutMessage).toEqual({ partialSuccess: { rejectedSpans: "42" } })

    const emptyMessage = Otlp.encodeResponseJson({ partialSuccess: { rejectedSpans: 42, errorMessage: "" } })
    expect(emptyMessage).toEqual({ partialSuccess: { rejectedSpans: "42" } })

    const warningOnly = Otlp.encodeResponseJson({ partialSuccess: { rejectedSpans: 0, errorMessage: "warn" } })
    expect(warningOnly).toEqual({ partialSuccess: { rejectedSpans: "0", errorMessage: "warn" } })

    const withMessage = Otlp.encodeResponseJson({
      partialSuccess: { rejectedSpans: 7, errorMessage: "some spans rejected" }
    })

    expect(withMessage).toEqual({
      partialSuccess: { rejectedSpans: "7", errorMessage: "some spans rejected" }
    })
  })
})

describe("Otlp.attributesAsJson", () => {
  it("converts all AnyValue variants, respects safe-integer boundaries, handles duplicates, and isolates __proto__", () => {
    const attrs: ReadonlyArray<Otlp.KeyValue> = [
      { key: "str", value: AnyValue.String({ value: "hello" }) },
      { key: "bool", value: AnyValue.Bool({ value: true }) },
      { key: "bytes", value: AnyValue.Bytes({ value: "AP8=" }) },
      { key: "int.maxSafe", value: AnyValue.Int({ value: BigInt(Number.MAX_SAFE_INTEGER) }) },
      { key: "int.overMaxSafe", value: AnyValue.Int({ value: BigInt(Number.MAX_SAFE_INTEGER) + 1n }) },
      { key: "int.minSafe", value: AnyValue.Int({ value: BigInt(Number.MIN_SAFE_INTEGER) }) },
      { key: "int.underMinSafe", value: AnyValue.Int({ value: BigInt(Number.MIN_SAFE_INTEGER) - 1n }) },
      { key: "dbl.finite", value: AnyValue.Double({ value: 1.5 }) },
      { key: "dbl.nan", value: AnyValue.Double({ value: Number.NaN }) },
      { key: "dbl.inf", value: AnyValue.Double({ value: Number.POSITIVE_INFINITY }) },
      { key: "dbl.ninf", value: AnyValue.Double({ value: Number.NEGATIVE_INFINITY }) },
      {
        key: "arr",
        value: AnyValue.Array({
          values: [
            AnyValue.String({ value: "x" }),
            AnyValue.Int({ value: 42n }),
            AnyValue.KvList({
              values: [{ key: "nested", value: AnyValue.Bool({ value: false }) }]
            })
          ]
        })
      },
      { key: "dup", value: AnyValue.String({ value: "first" }) },
      { key: "dup", value: AnyValue.String({ value: "second" }) },
      {
        key: "__proto__",
        value: AnyValue.KvList({
          values: [{ key: "polluted", value: AnyValue.Bool({ value: true }) }]
        })
      }
    ]

    const json = Otlp.attributesAsJson(attrs)

    expect(json["str"]).toBe("hello")
    expect(json["bool"]).toBe(true)
    expect(json["bytes"]).toBe("AP8=")
    expect(json["int.maxSafe"]).toBe(Number.MAX_SAFE_INTEGER)
    expect(json["int.overMaxSafe"]).toBe("9007199254740992")
    expect(json["int.minSafe"]).toBe(Number.MIN_SAFE_INTEGER)
    expect(json["int.underMinSafe"]).toBe("-9007199254740992")
    expect(json["dbl.finite"]).toBe(1.5)
    expect(json["dbl.nan"]).toBeNull()
    expect(json["dbl.inf"]).toBeNull()
    expect(json["dbl.ninf"]).toBeNull()
    expect(json["arr"]).toEqual(["x", 42, { nested: false }])
    expect(json["dup"]).toBe("second")
    expect(Object.hasOwn(json, "__proto__")).toBe(true)
    expect(json["__proto__"]).toEqual({ polluted: true })
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false)
    expect("polluted" in {}).toBe(false)
  })
})

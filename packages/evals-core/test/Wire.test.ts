import { describe, expect, it } from "@effect/vitest"
import { Message, Tool, Wire } from "@measuredintelligence/evals-core"
import { Result, Schema } from "effect"

describe("Wire.compact", () => {
  it("leaves out each field holding undefined and keeps null", () => {
    const message = Wire.compact<Message.Assistant>({
      role: "assistant",
      content: undefined,
      reasoning_content: null
    })

    expect(message).toStrictEqual({ role: "assistant", reasoning_content: null })
  })

  it("keeps a mirror's own extra keys", () => {
    const tool = Wire.compact<Tool.Tool>({
      name: Tool.Name.make("lookup"),
      description: undefined,
      cache_control: null
    })

    expect(tool).toStrictEqual({ name: Tool.Name.make("lookup"), cache_control: null })
  })

  it("rejects undefined for a required field, and a key the mirror doesn't have", () => {
    // @ts-expect-error `ToolCall.name` is required
    Wire.compact<Message.ToolCall>({ id: "call_1", name: undefined, arguments: "{}" })
    // @ts-expect-error `Assistant` has no `unknown_key`
    Wire.compact<Message.Assistant>({ role: "assistant", unknown_key: 1 })
    // @ts-expect-error `name` is required, beside a mirror's extra keys
    Wire.compact<Tool.Tool>({})
    // @ts-expect-error `name` can't be `undefined`, beside a mirror's extra keys
    Wire.compact<Tool.Tool>({ name: undefined })
  })
})

describe("Wire.canonicalJson", () => {
  it("serializes JSON with sorted keys and Python's default separators and escaping", () => {
    expect(Wire.canonicalJson({ b: 1, a: [true, null, "café"], c: { z: 2.5, y: 0 } })).toBe(
      "{\"a\": [true, null, \"caf\\u00e9\"], \"b\": 1, \"c\": {\"y\": 0, \"z\": 2.5}}"
    )
    expect(Wire.canonicalJson({ a: 1, b: 2 })).toBe(Wire.canonicalJson({ b: 2, a: 1 }))
  })
})

describe("Wire.Utf8Bytes", () => {
  it("encodes text as its UTF-8 bytes and reads them back as the same text, a leading byte order mark included", () => {
    for (const text of ["", "dummy", "Où est ma commande ? 🚚", "\uFEFFdummy"]) {
      const bytes = Schema.encodeSync(Wire.Utf8Bytes)(text)

      expect(bytes).toEqual(new TextEncoder().encode(text))
      expect(Schema.decodeSync(Wire.Utf8Bytes)(bytes)).toBe(text)
    }
  })

  it("refuses bytes that aren't UTF-8", () => {
    expect(Result.isFailure(Schema.decodeResult(Wire.Utf8Bytes)(new Uint8Array([0xff, 0xfe, 0x00])))).toBe(true)
  })
})

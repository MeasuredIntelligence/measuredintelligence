import { describe, expect, it } from "@effect/vitest"
import { Time } from "@measuredintelligence/evals-core"
import { DateTime, Effect, Option, Schema } from "effect"
import { TestClock } from "effect/testing"

describe("Time.EpochMillis", () => {
  const decode = Schema.decodeUnknownSync(Time.EpochMillis)

  it("decodes a non-negative integer and survives structuredClone", () => {
    const instant = decode(1_760_000_000_000)
    expect(structuredClone(instant)).toBe(instant)
  })

  it("rejects negative and fractional values", () => {
    expect(() => decode(-1)).toThrow()
    expect(() => decode(1.5)).toThrow()
  })

  it("converts to DateTime", () => {
    expect(DateTime.formatIso(Time.toDateTime(decode(1_760_000_000_000)))).toBe("2025-10-09T08:53:20.000Z")
  })

  it.effect("now reads Effect's Clock", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(1_760_000_000_000)
      expect(yield* Time.now).toBe(1_760_000_000_000)
    }))

  it("decodes MillisFromSeconds and rejects negative, NaN, and overflow", () => {
    const decodeMs = Schema.decodeUnknownOption(Time.MillisFromSeconds)

    expect(decodeMs(0.35)).toEqual(Option.some(350))
    expect(decodeMs(0)).toEqual(Option.some(0))
    expect(decodeMs(-1)).toEqual(Option.none())
    expect(decodeMs(Number.NaN)).toEqual(Option.none())
    expect(decodeMs(1e308)).toEqual(Option.none())
  })

  it("decodes FromUtcString for ISO, space-separated, and naive T-separated timestamps as UTC", () => {
    const decodeUtc = Schema.decodeUnknownOption(Time.FromUtcString)
    const expected = Date.parse("2026-04-02T12:34:56.100Z")

    expect(decodeUtc("2026-04-02T12:34:56.100Z")).toEqual(Option.some(expected))
    expect(decodeUtc("2026-04-02 12:34:56.100000")).toEqual(Option.some(expected))
    expect(decodeUtc("2026-04-02T12:34:56.100000")).toEqual(Option.some(expected))
    expect(decodeUtc("   ")).toEqual(Option.none())
  })

  it("decodes EpochMillisFromNanos using bigint division without precision loss", () => {
    const decodeNanos = Schema.decodeUnknownOption(Time.EpochMillisFromNanos)

    expect(decodeNanos(1_712_345_678_250_000_000n)).toEqual(Option.some(1_712_345_678_250))
    expect(decodeNanos(999_999n)).toEqual(Option.none())
    expect(decodeNanos(0n)).toEqual(Option.none())
    expect(decodeNanos(-1n)).toEqual(Option.none())
    expect(decodeNanos(10_000_000_000_000_000_000_000_000n)).toEqual(Option.none())
  })
})

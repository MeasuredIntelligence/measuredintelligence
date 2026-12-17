import { describe, expect, it } from "@effect/vitest"
import { Time } from "@measuredintelligence/evals-core"
import { DateTime, Effect, Schema } from "effect"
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
})

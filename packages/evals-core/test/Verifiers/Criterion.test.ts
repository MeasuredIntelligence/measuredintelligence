import { describe, expect, it } from "@effect/vitest"
import { Criterion } from "@measuredintelligence/evals-core"
import { criteria } from "@measuredintelligence/evals-core/fixtures/verifiers/criteria"
import { Result, Schema } from "effect"

const decode = Schema.decodeUnknownResult(Criterion.Criterion)

const encode = Schema.encodeSync(Criterion.Criterion)

describe("Criterion", () => {
  it("decodes every criterion verifiers accepts, as written and as verifiers dumps it, and encodes each back unchanged", () => {
    for (const { name, criterion, dumped } of criteria.valid) {
      for (const written of [criterion, dumped]) {
        expect({ name, encoded: encode(Result.getOrThrow(decode(written))) }).toStrictEqual({ name, encoded: written })
      }
    }
  })

  it("leaves the keys a criterion leaves out absent, meaning verifiers' defaults", () => {
    const written = criteria.valid.find(({ name }) => name === "only a name and text")?.criterion
    const sparse = Result.getOrThrow(decode(written))

    expect(sparse).not.toHaveProperty("weight")
    expect(sparse).not.toHaveProperty("choices")
  })

  it("rejects every criterion verifiers rejects", () => {
    for (const { name, criterion } of criteria.invalid) expect(Result.isFailure(decode(criterion)), name).toBe(true)
  })

  it("rejects what only verifiers' lax loading of a rubric file coerces, which the JSON it writes never holds", () => {
    expect(criteria.lax.length).toBeGreaterThan(0)

    for (const { name, criterion, dumped } of criteria.lax) {
      expect(dumped, name).not.toBeNull()
      expect(Result.isFailure(decode(criterion)), name).toBe(true)
    }
  })
})

describe("Criterion.normalizeChoice", () => {
  it("scores each choice as verifiers' normalize_choice does", () => {
    for (const { choices, scores } of criteria.scores) {
      expect(Object.fromEntries(choices.map((choice) => [choice, Criterion.normalizeChoice(choice, choices)])))
        .toEqual(scores)
    }
  })
})

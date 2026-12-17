import { describe, expect, it } from "@effect/vitest"
import { Verifiers } from "@measuredintelligence/evals-core"
import { Schema } from "effect"

describe("Verifiers.Scores", () => {
  it("survives structuredClone, so a scorer can run in another process", () => {
    const scores = Schema.decodeSync(Verifiers.Scores)({
      rewards: { same_call: { score: 1 }, equivalent: null },
      metrics: { match: 0 }
    })

    expect(Schema.decodeSync(Verifiers.Scores)(structuredClone(scores))).toEqual(scores)
  })
})

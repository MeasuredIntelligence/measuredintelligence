import { describe, expect, it } from "@effect/vitest"
import { Ids, Score, Trace } from "@measuredintelligence/evals-core"
import { Effect, Schema } from "effect"

const rewardsOf = Schema.decodeSync(Trace.Rewards)

const metricsOf = Schema.decodeSync(Trace.Metrics)

const rewards = (weighted: typeof Trace.Rewards.Encoded, metrics: typeof Trace.Metrics.Encoded = {}) => ({
  rewards: rewardsOf(weighted),
  metrics: metricsOf(metrics)
})

const name = Ids.ScorerName.make

const scores = (first: number, ...rest: ReadonlyArray<number>): readonly [Score.Score, ...Array<Score.Score>] => [
  Score.Score.make(first),
  ...rest.map((value) => Score.Score.make(value))
]

const unitScores = Schema.Array(Score.Score)

const graded = (score: number | null) => rewards({ group: { score: 0.75 } }, { "group/confirms": score })

describe("Score.attempt", () => {
  it("is the weighted mean of the rewards that ran: verifiers' reward over the total weight", () => {
    expect(Score.attempt(rewards({ same_call: { score: 1 }, equivalent: { score: 0 } }), [])).toBe(0.5)
    expect(Score.attempt(rewards({ same_call: { score: 1, weight: 3 }, equivalent: { score: 0 } }), [])).toBe(0.75)
    expect(Score.attempt(rewards({ same_call: { score: 1 }, equivalent: null }), [])).toBe(1)
  })

  it("has no score when no reward ran, or the weights sum to zero", () => {
    expect(Score.attempt(rewards({}), [])).toBeNull()
    expect(Score.attempt(rewards({ equivalent: null }), [])).toBeNull()
    expect(Score.attempt(rewards({ zero: { score: 1, weight: 0 } }), [])).toBeNull()
  })

  it("is 0 when a required reward scored below 1, and ignores a required reward that didn't run", () => {
    const partial = rewards({ same_call: { score: 0.9 }, equivalent: { score: 1 } })
    expect(Score.attempt(partial, [name("same_call")])).toBe(0)
    expect(Score.attempt(partial, [name("equivalent")])).toBe(0.95)
    expect(Score.attempt(rewards({ same_call: null, equivalent: { score: 1 } }), [name("same_call")])).toBe(1)
  })

  it("counts a zero-weight reward for nothing in the mean, but still gates on it when it is required", () => {
    const mixed = rewards({ a: { score: 1, weight: 0 }, b: { score: 0, weight: 1 } })
    expect(Score.attempt(mixed, [])).toBe(0)
    expect(Score.attempt(mixed, [name("a")])).toBe(0)

    const failing = rewards({ a: { score: 0.5, weight: 0 }, b: { score: 1, weight: 1 } })
    expect(Score.attempt(failing, [])).toBe(1)
    expect(Score.attempt(failing, [name("a")])).toBe(0)
  })

  it("is 0 when a required metric (a criterion's) scored below 1, and ignores one answered n/a or not required", () => {
    expect(Score.attempt(graded(0.5), [name("group/confirms")])).toBe(0)
    expect(Score.attempt(graded(1), [name("group/confirms")])).toBe(0.75)
    expect(Score.attempt(graded(null), [name("group/confirms")])).toBe(0.75)
    expect(Score.attempt(graded(0.5), [])).toBe(0.75)
    expect(Score.attempt(graded(0.5), [name("group")])).toBe(0)
  })

  it("throws on a reward outside [0, 1], which verifiers allows but none of our scorers writes", () => {
    expect(() => Score.attempt(rewards({ same_call: { score: 1.5 } }), [])).toThrow()
    expect(() => Score.attempt(rewards({ same_call: { score: -0.5 } }), [])).toThrow()
  })
})

const reward = (weighted: Trace.Rewards) =>
  Trace.reward({ task: { type: "dummy", data: {} }, agent: { config: {} }, rewards: weighted })

describe("Score.normalize", () => {
  it("weighs each reward that ran over their total, so verifiers' plain sum is the attempt's score", () => {
    const unequal = rewards({ same_call: { score: 1, weight: 3 }, equivalent: { score: 0 }, skipped: null })

    expect(Score.normalize(unequal, [])).toEqual(
      rewardsOf({ same_call: { score: 1, weight: 0.75 }, equivalent: { score: 0, weight: 0.25 }, skipped: null })
    )
    expect(reward(Score.normalize(unequal, []))).toBe(Score.attempt(unequal, []))
  })

  it("weighs every reward 0 when a required one zeroed the attempt, or the weights sum to 0, keeping their scores", () => {
    const partial = rewards({ same_call: { score: 0.5, weight: 2 }, equivalent: { score: 1 } })

    expect(Score.normalize(partial, [name("same_call")])).toEqual(
      rewardsOf({ same_call: { score: 0.5, weight: 0 }, equivalent: { score: 1, weight: 0 } })
    )
    expect(Score.normalize(rewards({ zero: { score: 1, weight: 0 } }), [])).toEqual(
      rewardsOf({ zero: { score: 1, weight: 0 } })
    )
    expect(Score.normalize(rewards({ group: { score: 1 } }, { "group/confirms": 0 }), [name("group/confirms")]))
      .toEqual(rewardsOf({ group: { score: 1, weight: 0 } }))
  })

  it.effect.prop(
    "verifiers' sum of the normalized rewards is the attempt's score, or 0 without one",
    [
      Schema.Array(
        Schema.NullOr(
          Schema.Struct({
            score: Score.Score,
            weight: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))
          })
        )
      ),
      Schema.Boolean
    ],
    ([generated, requireFirst]) =>
      Effect.sync(() => {
        const scored = rewards(Object.fromEntries(generated.map((r, i) => [`r${i}`, r])))
        const required = requireFirst ? [name("r0")] : []

        expect(reward(Score.normalize(scored, required))).toBeCloseTo(Score.attempt(scored, required) ?? 0)
      })
  )
})

describe("Score.episode", () => {
  it("combines attempt scores by mode", () => {
    expect(Score.episode(scores(1, 0.5, 0), "mean")).toBe(0.5)
    expect(Score.episode(scores(1, 0.5, 0.75), "min")).toBe(0.5)
    expect(Score.episode(scores(1, 1, 1), "all-pass")).toBe(1)
    expect(Score.episode(scores(1, 0.99, 1), "all-pass")).toBe(0)
    expect(Score.episode(scores(0, 0.99, 1), "any")).toBe(1)
    expect(Score.episode(scores(0, 0.99, 0.5), "any")).toBe(0)

    for (const mode of Score.Mode.literals) expect(Score.episode([], mode)).toBeNull()
  })

  it.effect.prop(
    "min ≤ mean, all-pass is 1 exactly when min is 1, and any exactly when one is 1",
    [unitScores],
    ([generated]) =>
      Effect.sync(() => {
        if (generated.length === 0) return
        expect(Score.episode(generated, "min")!).toBeLessThanOrEqual(Score.episode(generated, "mean")! + 1e-12)
        expect(Score.episode(generated, "all-pass")).toBe(Score.episode(generated, "min") === 1 ? 1 : 0)
        expect(Score.episode(generated, "any")).toBe(generated.includes(Score.Score.make(1)) ? 1 : 0)
      })
  )
})

describe("Score.summarize", () => {
  it("counts, and takes the mean and the median (the middle two's mean for an even count)", () => {
    expect(Score.summarize(scores(1, 0, 1))).toEqual({ count: 3, mean: 2 / 3, median: 1 })
    expect(Score.summarize(scores(0, 1, 0.5, 1))).toEqual({ count: 4, mean: 0.625, median: 0.75 })
  })

  it.effect.prop(
    "the mean of yes/no scores is the pass rate",
    [Schema.Array(Schema.Boolean)],
    ([passes]) =>
      Effect.sync(() => {
        const [first, ...rest] = passes.map((pass) => (pass ? 1 : 0))

        if (first === undefined) return
        expect(Score.summarize(scores(first, ...rest)).mean).toBeCloseTo(passes.filter(Boolean).length / passes.length)
      })
  )

  it("survives structuredClone, and needs at least one score", () => {
    const summary = Schema.decodeSync(Score.Summary)(Score.summarize(scores(0.25, 1)))
    expect(Schema.decodeSync(Score.Summary)(structuredClone(summary))).toEqual(summary)
    expect(() => Schema.decodeSync(Score.Summary)({ count: 0, mean: 0, median: 0 })).toThrow()
  })
})

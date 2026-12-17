import { describe, expect, it } from "@effect/vitest"
import { JudgeCall } from "@measuredintelligence/evals-core"
import { judgeCalls } from "@measuredintelligence/evals-core/fixtures/verifiers/judgeCalls"
import { Schema } from "effect"

const encode = Schema.encodeSync(JudgeCall.JudgeCall)

const decode = Schema.decodeUnknownSync(JudgeCall.JudgeCall)

describe("JudgeCall", () => {
  it("round-trips each record verifiers wrote", () => {
    for (const { name, judge_calls } of judgeCalls.cases) {
      expect({ name, calls: judge_calls.map((call) => encode(decode(call))) }).toStrictEqual({
        name,
        calls: judge_calls
      })
    }
  })

  it("takes a request of any shape a judge records, as record_judge_call does, but not one that isn't a mapping", () => {
    const recorded = encode(decode(judgeCalls.cases[0]?.judge_calls[0]))
    const decision = { ...recorded, request: { prompt: "Is it resolved?", choices: ["yes", "no"], seed: 7 } }

    expect(encode(decode(decision))).toStrictEqual(decision)
    expect(() => decode({ ...recorded, request: ["Is it resolved?"] })).toThrow()
  })
})

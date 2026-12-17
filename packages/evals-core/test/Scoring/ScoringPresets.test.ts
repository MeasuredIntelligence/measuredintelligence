import { describe, expect, it } from "@effect/vitest"
import { Env, Ids, ReplayEnv, ScoringPresets } from "@measuredintelligence/evals-core"
import { Option, Result, Schema } from "effect"

const judge = Ids.ModelId.make("dummy/judge")

const decode = Schema.decodeUnknownSync(Env.EnvConfig)

const encode = Schema.encodeSync(Env.EnvConfig)

const balanced = Result.getOrThrow(ScoringPresets.config("balanced", Option.some(judge)))

const criteria = Result.getOrThrow(ScoringPresets.config("criteria", Option.some(judge)))

const strict = Result.getOrThrow(ScoringPresets.config("strict", Option.none()))

const trajectory = Result.getOrThrow(ScoringPresets.config("trajectory", Option.some(judge)))

describe("ScoringPresets", () => {
  const presets = [
    [
      "balanced",
      balanced,
      {
        id: "replay",
        points: { take: { type: "sample", k: 8 } },
        taskset: {
          fromBaseline: {
            metrics: { same_call: { scorer: "match" } },
            judges: {
              good_step: { scorer: "sensible_step", model: judge, turns: { final: false } },
              right_answer: { scorer: "equivalence", model: judge, turns: { final: true } }
            }
          }
        },
        episode: { rewards: {}, metrics: { replies: {} } }
      }
    ],
    [
      "criteria",
      criteria,
      {
        id: "replay",
        points: { take: { type: "sample", k: 8 } },
        taskset: {
          criteria: {
            basics: {
              model: judge,
              criteria: [
                {
                  name: "follows_instructions",
                  text: "The reply follows the system prompt's instructions that apply at this point.",
                  meanings: { no: "It breaks an instruction of the system prompt that applies here." },
                  notApplicable: "No instruction of the system prompt applies at this point."
                },
                {
                  name: "no_invented_facts",
                  text: "The reply states as fact only what the session before it supports.",
                  meanings: { no: "It states something as fact that nothing in the session supports." },
                  notApplicable: "The reply states no fact."
                }
              ]
            }
          }
        },
        episode: { rewards: {}, metrics: {} }
      }
    ],
    [
      "trajectory",
      trajectory,
      {
        id: "replay",
        points: { take: { type: "sample", k: 8 } },
        taskset: {},
        episode: { rewards: { trajectory: { model: judge } }, metrics: {} }
      }
    ],
    [
      "strict",
      strict,
      {
        id: "replay",
        points: { take: "all" },
        taskset: { fromBaseline: { rewards: { same_call: { scorer: "match" } } } },
        required: ["same_call"],
        episode: { rewards: { replies: { mode: "all-pass" } }, metrics: {} }
      }
    ]
  ] as const

  it("are each the whole decoded form of the sparse config a client would write", () => {
    for (const [name, preset, sparse] of presets) expect(preset, name).toEqual(decode(sparse))
  })

  it("each decode through EnvConfig, its checks included, as they are", () => {
    for (const [name, preset] of presets) expect(decode(encode(preset)), name).toEqual(preset)
  })

  it("name only the judge they are given", () => {
    expect(ReplayEnv.models(balanced).map(({ model }) => model)).toEqual([judge, judge])
    expect(ReplayEnv.models(criteria).map(({ model }) => model)).toEqual([judge])
    expect(ReplayEnv.models(trajectory).map(({ model }) => model)).toEqual([judge])
    expect(ReplayEnv.models(strict)).toEqual([])
  })
})

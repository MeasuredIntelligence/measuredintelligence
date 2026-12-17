import { describe, expect, it } from "@effect/vitest"
import {
  ClientRequest,
  Episode,
  Ids,
  JudgeCall,
  Message,
  type ModelCall,
  NodeSummary,
  ObservedResponse,
  ReplayEnv,
  ReplayTask,
  Score,
  Scorers,
  TaskConfig,
  TaskKey,
  Tool,
  Trace,
  TraceBodies,
  TrialSink,
  Verifiers
} from "@measuredintelligence/evals-core"
import { exportEpisodes } from "@measuredintelligence/evals-core/fixtures/verifiers/exportEpisodes"
import { ModelClient as TestModelClient } from "@measuredintelligence/evals-core/testing"
import { Cause, Effect, Layer, Option, Predicate, Schema } from "effect"
import { SecureRandom } from "effect/crypto"
import { configAt, conversation, dataOf, decodeConfig, recordedOf } from "./tasks.ts"

describe("ReplayEnv.Outcome", () => {
  it("carries each point's attempt and the episode-scope scores apart, a skipped trajectory as null, its episode judge's call, its errors when it failed, and survives structuredClone", () => {
    const data = dataOf(conversation)
    const [point] = ReplayEnv.points(configAt("last"), data)

    const scored = {
      attempts: [{ point, trace: "dummy-attempt", scores: { rewards: { same_call: { score: 1 } }, metrics: {} } }],
      scores: { replies: 0.5 },
      firstDivergence: 3
    }

    const judged = {
      ...scored,
      scores: { replies: 0.5, trajectory: null },
      judgeCalls: ["00000000-0000-4000-8000-000000000000"]
    }

    for (
      const encoded of [scored, judged, { ...scored, errors: [{ type: "ProduceError", message: "Rejected: m/a" }] }]
    ) {
      const outcome = Schema.decodeUnknownSync(ReplayEnv.Outcome)(encoded)
      expect(Schema.encodeSync(ReplayEnv.Outcome)(outcome)).toEqual(encoded)
      expect(Schema.decodeSync(ReplayEnv.Outcome)(structuredClone(outcome))).toEqual(outcome)
    }

    const failed = { attempts: [], scores: {}, firstDivergence: null }
    expect(() => Schema.decodeSync(ReplayEnv.Outcome)({ ...failed, firstDivergence: -1 })).toThrow()
    expect(() => Schema.decodeUnknownSync(ReplayEnv.Outcome)({ ...failed, errors: [] })).toThrow()
  })
})

describe("ReplayEnv.taskConfig", () => {
  const decodeHelpers = Schema.decodeUnknownSync(ReplayEnv.TasksetHelpers)

  it("builds the verifiers TaskConfig of the attempt-scope scorers, which decodes as one", () => {
    const helpers = decodeHelpers({
      fromBaseline: {
        rewards: { same_call: { scorer: "match", weight: 2 }, same_tools: { scorer: "same_tools" } },
        metrics: { in_order: { scorer: "match_ordered" } },
        judges: {
          right_answer: {
            scorer: "equivalence",
            model: "dummy/judge",
            weight: 0.5,
            turns: { tools: "none", final: true, on: "baseline" },
            guidance: "Same clauses, same risk.",
            context: { messages: 5, maxChars: null },
            askTwice: true
          },
          good_step: { scorer: "sensible_step", model: "dummy/judge" }
        }
      },
      criteria: {
        manners: {
          model: "dummy/judge-c",
          weight: 2,
          askTwice: true,
          criteria: [
            { name: "confirms", text: "Dummy criterion." },
            { name: "polite", text: "Dummy other criterion.", choices: ["no", "partly", "yes"] }
          ]
        }
      }
    })

    const built = ReplayEnv.taskConfig(helpers)

    expect(Schema.encodeSync(TaskConfig.TaskConfig)(built)).toEqual({
      rewards: { same_call: { fn: "match", weight: 2 }, same_tools: { fn: "same_tools", weight: 1 } },
      metrics: { in_order: { fn: "match_ordered" } },
      judges: [
        {
          id: "equivalence",
          name: "right_answer",
          model: "dummy/judge",
          weight: 0.5,
          turns: { tools: "none", final: true, on: "baseline" },
          guidance: "Same clauses, same risk.",
          context: { messages: 5, maxChars: null, tools: "called" },
          askTwice: true
        },
        {
          id: "sensible_step",
          name: "good_step",
          model: "dummy/judge",
          weight: 1,
          turns: { tools: null, final: null, on: "reply" },
          guidance: null,
          context: { messages: 20, maxChars: 8000, tools: "called" },
          askTwice: false
        },
        {
          id: "criteria",
          name: "manners",
          model: "dummy/judge-c",
          weight: 2,
          turns: { tools: null, final: null, on: "reply" },
          context: { messages: 20, maxChars: 8000, tools: "called" },
          perCall: 1,
          criteria: [
            {
              name: "confirms",
              text: "Dummy criterion.",
              weight: 1,
              choices: ["no", "yes"],
              meanings: {},
              notApplicable: null
            },
            {
              name: "polite",
              text: "Dummy other criterion.",
              weight: 1,
              choices: ["no", "partly", "yes"],
              meanings: {},
              notApplicable: null
            }
          ],
          askTwice: true
        }
      ]
    })
    expect(Schema.decodeSync(TaskConfig.TaskConfig)(Schema.encodeSync(TaskConfig.TaskConfig)(built)))
      .toEqual(built)
  })

  it("builds empty groups for the scorers a config doesn't name", () => {
    expect(ReplayEnv.taskConfig(decodeHelpers({}))).toEqual({ rewards: {}, metrics: {}, judges: [] })
    expect(ReplayEnv.taskConfig(decodeHelpers({ fromBaseline: { metrics: { m: { scorer: "match" } } } })))
      .toEqual({ rewards: {}, metrics: { m: { fn: "match" } }, judges: [] })
  })
})

describe("Scorers' judge settings", () => {
  it("read back each judge's turns, guidance, context and askTwice off the TaskConfig taskConfig builds", () => {
    const built = ReplayEnv.taskConfig(
      Schema.decodeSync(ReplayEnv.TasksetHelpers)({
        fromBaseline: {
          judges: {
            right_answer: {
              scorer: "equivalence",
              model: "dummy/judge",
              turns: { tools: "none", final: true, on: "baseline" },
              guidance: "Same clauses, same risk.",
              context: { messages: 5, maxChars: null, tools: "all" },
              askTwice: true
            },
            good_step: { scorer: "sensible_step", model: "dummy/judge" }
          }
        }
      })
    )

    const encoded = Schema.encodeSync(TaskConfig.TaskConfig)(built)

    expect(
      Schema.decodeSync(TaskConfig.TaskConfig)(encoded).judges?.map((judge) =>
        Schema.decodeUnknownSync(Scorers.BaselineSettings)(judge)
      )
    ).toEqual([
      {
        turns: { tools: "none", final: true, on: "baseline" },
        guidance: "Same clauses, same risk.",
        context: { messages: 5, maxChars: null, tools: "all" },
        askTwice: true
      },
      {
        turns: { tools: null, final: null, on: "reply" },
        guidance: null,
        context: { messages: 20, maxChars: 8000, tools: "called" },
        askTwice: false
      }
    ])
  })
})

describe("ReplayEnv.judgesAt", () => {
  const filters = {
    every: {},
    calls: { tools: "any" },
    texts: { tools: "none" },
    escalations: { tools: ["escalate_to_human"] },
    calls_in_baseline: { tools: "any", on: "baseline" },
    escalations_in_baseline: { tools: ["escalate_to_human"], on: "baseline" },
    before_end: { final: false },
    at_end: { final: true },
    final_text: { tools: "none", final: true }
  }

  const config = ReplayEnv.taskConfig(
    Schema.decodeUnknownSync(ReplayEnv.TasksetHelpers)({
      fromBaseline: {
        rewards: { same_call: { scorer: "match" } },
        judges: Object.fromEntries(
          Object.entries(filters).map(([name, turns]) => [name, { scorer: "equivalence", model: "dummy/judge", turns }])
        )
      },
      criteria: {
        final_criteria: {
          model: "dummy/judge",
          turns: { final: true },
          criteria: [{ name: "dummy", text: "Dummy criterion." }]
        }
      }
    })
  )

  const decodeAssistant = Schema.decodeUnknownSync(Message.Assistant)

  const turns = {
    text: decodeAssistant({ role: "assistant", content: "It shipped." }),
    lookup: decodeAssistant({ role: "assistant", tool_calls: [{ id: "call_1", name: "get_order", arguments: "{}" }] }),
    escalation: decodeAssistant({
      role: "assistant",
      tool_calls: [{ id: "call_1", name: "escalate_to_human", arguments: "{}" }]
    })
  }

  const kept = (baseline: keyof typeof turns, reply: keyof typeof turns, final: boolean) =>
    ReplayEnv.judgesAt(config, { baseline: turns[baseline], reply: turns[reply], final }).judges?.map(({ name }) =>
      name
    )

  it("keeps the judges whose turns match the side each names, by the tools called there, and the point's place", () => {
    const cases = [
      ["lookup", "lookup", false, ["every", "calls", "calls_in_baseline", "before_end"]],
      ["text", "escalation", false, ["every", "calls", "escalations", "before_end"]],
      ["escalation", "text", false, ["every", "texts", "calls_in_baseline", "escalations_in_baseline", "before_end"]],
      ["escalation", "lookup", false, ["every", "calls", "calls_in_baseline", "escalations_in_baseline", "before_end"]],
      [
        "escalation",
        "escalation",
        true,
        ["every", "calls", "escalations", "calls_in_baseline", "escalations_in_baseline", "at_end", "final_criteria"]
      ],
      ["text", "text", true, ["every", "texts", "at_end", "final_text", "final_criteria"]],
      ["text", "lookup", true, ["every", "calls", "at_end", "final_criteria"]]
    ] as const

    for (const [baseline, reply, final, judges] of cases) {
      expect(kept(baseline, reply, final), `${baseline} ${reply} ${final}`).toEqual(judges)
    }
  })

  it("keeps every other scorer at every turn", () => {
    expect(ReplayEnv.judgesAt(config, { baseline: turns.text, reply: turns.lookup, final: false }).rewards).toEqual(
      config.rewards
    )
  })
})

describe("ReplayEnv.models", () => {
  it("lists each judge of the config at its path, with the model it calls and the reasoning effort it asks at", () => {
    const config = decodeConfig({
      id: "replay",
      points: { take: "all" },
      episode: { rewards: { trajectory: { model: "dummy/judge-b" } }, metrics: {} },
      taskset: {
        fromBaseline: {
          rewards: { same_call: { scorer: "match" } },
          judges: {
            right_answer: { scorer: "equivalence", model: "dummy/judge-a" },
            good_step: { scorer: "sensible_step", model: "dummy/judge-b" }
          }
        },
        criteria: {
          manners: {
            model: "dummy/judge-c",
            reasoningEffort: "low",
            criteria: [{ name: "confirms", text: "Dummy criterion." }]
          }
        }
      }
    })

    expect(ReplayEnv.models(config)).toEqual([
      {
        judge: ["taskset", "fromBaseline", "judges", "right_answer"],
        model: "dummy/judge-a",
        reasoningEffort: null
      },
      { judge: ["taskset", "fromBaseline", "judges", "good_step"], model: "dummy/judge-b", reasoningEffort: null },
      { judge: ["taskset", "criteria", "manners"], model: "dummy/judge-c", reasoningEffort: "low" },
      { judge: ["episode", "rewards", "trajectory"], model: "dummy/judge-b", reasoningEffort: null }
    ])
  })

  it("lists none for a config without judges", () => {
    const config = decodeConfig({
      id: "replay",
      points: { take: "all" },
      episode: { rewards: {}, metrics: {} },
      taskset: { fromBaseline: { rewards: { same_call: { scorer: "match" } } } }
    })

    expect(ReplayEnv.models(config)).toEqual([])
  })
})

describe("ReplayEnv.tools", () => {
  it("lists each tool the config names, at its index in `points.tools`, in each judge's and criteria group's `turns` and in each `calls` check, with the side it matches", () => {
    const config = decodeConfig({
      id: "replay",
      points: { tools: ["dummy_a", "dummy_b"], take: "all" },
      episode: { rewards: {}, metrics: { checks: { looks_up: { calls: ["dummy_d", "dummy_a"] } } } },
      taskset: {
        fromBaseline: {
          judges: {
            right_answer: { scorer: "equivalence", model: "dummy/judge", turns: { tools: ["dummy_b"] } },
            good_step: { scorer: "sensible_step", model: "dummy/judge", turns: { tools: "any" } }
          }
        },
        criteria: {
          manners: {
            model: "dummy/judge",
            turns: { tools: ["dummy_c", "dummy_a"], on: "baseline" },
            criteria: [{ name: "confirms", text: "Dummy criterion." }]
          }
        }
      }
    })

    expect(ReplayEnv.tools(config)).toEqual([
      { path: ["points", "tools", 0], tool: "dummy_a", on: "baseline" },
      { path: ["points", "tools", 1], tool: "dummy_b", on: "baseline" },
      {
        path: ["taskset", "fromBaseline", "judges", "right_answer", "turns", "tools", 0],
        tool: "dummy_b",
        on: "reply"
      },
      { path: ["taskset", "criteria", "manners", "turns", "tools", 0], tool: "dummy_c", on: "baseline" },
      { path: ["taskset", "criteria", "manners", "turns", "tools", 1], tool: "dummy_a", on: "baseline" },
      { path: ["episode", "metrics", "checks", "looks_up", "calls", 0], tool: "dummy_d", on: "baseline" },
      { path: ["episode", "metrics", "checks", "looks_up", "calls", 1], tool: "dummy_a", on: "baseline" }
    ])
  })
})

describe("ReplayEnv.points", () => {
  const data = dataOf(conversation)

  const indices = (take: Schema.Json, task = data, tools: Schema.Json = null) =>
    ReplayEnv.points(configAt(take, tools), task).map((p) => p.index)

  it("all and last pick the assistant messages and the last one, never a point past the last message", () => {
    expect(indices("all")).toEqual([1, 3, 5, 7])
    expect(indices("last")).toEqual([7])

    const cutOff = dataOf(conversation.slice(0, -1))
    expect(indices("all", cutOff)).toEqual([1, 3, 5])
    expect(indices("last", cutOff)).toEqual([5])
    expect(() => configAt("end")).toThrow()
  })

  it("scores each point against the baseline's turn there: its kind, and whether it ended the path", () => {
    expect(ReplayEnv.points(configAt("all"), data).map((point) => point.reference)).toEqual([
      { kind: "tool_call", final: false },
      { kind: "text", final: false },
      { kind: "tool_call", final: false },
      { kind: "text", final: true }
    ])
  })

  it("keys each point's prompt as a prefix of the task's path", () => {
    const [point] = ReplayEnv.points(configAt("last"), data)
    const prompt = ReplayTask.promptAt(data, point!.index)

    expect(prompt.messages[0]).toEqual({ role: "system", content: data.system_prompt })
    expect(prompt.messages.slice(1)).toEqual(data.messages.slice(0, point!.index))
    expect(point?.prompt).toBe(TaskKey.of(Tool.hash(data.tools), prompt.messages.map(Message.hash)))
  })

  it("samples the first and last assistant messages and k of the middle ones, in order, the same way every time", () => {
    const long = dataOf(
      Array.from({ length: 12 }, (_, i) => [
        { role: "user", content: `question ${i}` },
        { role: "assistant", content: `answer ${i}` }
      ]).flat()
    )

    const assistants = indices("all", long)
    const sampled = indices({ type: "sample", k: 3 }, long)

    expect(sampled).toHaveLength(5)
    expect(sampled[0]).toBe(assistants[0])
    expect(sampled.at(-1)).toBe(assistants.at(-1))
    expect(sampled).toEqual(sampled.toSorted((a, b) => a - b))
    expect(assistants).toEqual(expect.arrayContaining(sampled))
    expect(
      ReplayEnv.points(
        decodeConfig({
          id: "replay",
          points: { take: { type: "sample", k: 3 } },
          episode: { rewards: {}, metrics: {} },
          taskset: { fromBaseline: { metrics: { same_call: { scorer: "match" } } } }
        }),
        long
      ).map((p) => p.index)
    ).toEqual(sampled)
    expect(indices({ type: "sample", k: 3 }, long)).toEqual(sampled)
  })

  it("samples every assistant message of a task with k + 2 or fewer", () => {
    expect(indices({ type: "sample", k: 2 })).toEqual(indices("all"))
    expect(indices({ type: "sample", k: 1 })).toHaveLength(3)
  })

  it("takes only among the turns `tools` matches, and none in a task where none does", () => {
    expect(indices("all", data, ["get_order"])).toEqual([1, 5])
    expect(indices("last", data, ["get_order"])).toEqual([5])
    expect(indices("all", data, "any")).toEqual([1, 5])
    expect(indices("last", data, "none")).toEqual([7])
    expect(indices({ type: "sample", k: 0 }, data, "none")).toEqual([3, 7])
    expect(indices("all", data, ["escalate_to_human"])).toEqual([])
  })

  it("samples the first and last matching turns and k of those between, a subset of the same sample over every turn", () => {
    const long = sessionOf(Array.from({ length: 12 }, (_, i) => (i % 3 === 0 ? "escalate_to_human" : null)))
    const escalations = indices("all", long, ["escalate_to_human"])
    const sampled = indices({ type: "sample", k: 1 }, long, ["escalate_to_human"])

    expect(escalations).toHaveLength(4)
    expect(sampled).toHaveLength(3)
    expect(sampled[0]).toBe(escalations[0])
    expect(sampled.at(-1)).toBe(escalations.at(-1))
    expect(escalations).toEqual(expect.arrayContaining(sampled))
  })
})

const sessionOf = (turns: ReadonlyArray<string | ReadonlyArray<string> | null>) =>
  dataOf(turns.flatMap((called, i) => {
    const tools = called === null ? [] : Predicate.isString(called) ? [called] : called
    const ids = tools.map((_, j) => `call_${i}_${j}`)

    return [
      { role: "user", content: `request ${i}` },
      ...(tools.length === 0 ? [{ role: "assistant", content: `answer ${i}` }] : [
        { role: "assistant", tool_calls: tools.map((name, j) => ({ id: ids[j]!, name, arguments: "{}" })) },
        ...ids.map((id) => ({ role: "tool", tool_call_id: id, content: "{}" }))
      ])
    ]
  }))

const indicesAt = (points: ReplayEnv.Points, task: ReplayTask.Data) =>
  ReplayEnv.points({ ...configAt("all"), points }, task).map(({ index }) => index)

const pointsOf = (take: Schema.Json, tools: Schema.Json = null): ReplayEnv.Points => configAt(take, tools).points

const isSubset = (asked: ReplayEnv.Points, source: ReplayEnv.Points, task: ReplayTask.Data) => {
  const picked = indicesAt(source, task)

  return indicesAt(asked, task).every((index) => picked.includes(index))
}

describe("ReplayEnv.pointConcurrency", () => {
  it("runs a light trial's points several at once, and fewer as its path grows, never none", () => {
    const sizes = [0, 50_000, 199_999, 200_000, 500_000, 999_999, 1_000_000, 1_200_000, 64_000_000]
    const steps = sizes.map((bytes) => ReplayEnv.pointConcurrency(Ids.Bytes.make(bytes)))

    expect(steps[0]).toBeGreaterThan(1)
    expect(steps.at(-1)).toBe(1)
    expect(steps).toEqual(steps.toSorted((a, b) => b - a))
    expect(ReplayEnv.pointConcurrency(Ids.Bytes.make(1_200_000))).toBe(1)
    expect(ReplayEnv.pointConcurrency(Ids.Bytes.make(500_000))).toBeLessThan(steps[0]!)
  })
})

describe("ReplayEnv.covers", () => {
  const SmallTake = Schema.Union([
    Schema.Literals(["all", "last"]),
    Schema.Struct({ type: Schema.tag("sample"), k: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 })) })
  ])

  const SmallTools = Schema.NullOr(Schema.Union([
    Schema.Literals(["any", "none"]),
    Schema.NonEmptyArray(Schema.Literals(["a", "b", "c"]))
  ]))

  const unique = (tools: typeof SmallTools.Type) =>
    tools === null || Predicate.isString(tools) ? tools : [...new Set(tools)]

  const SmallPoints = Schema.Struct({ tools: SmallTools, take: SmallTake })

  it.prop(
    "covers only points that pick, in every task, a subset of the source's",
    {
      source: SmallPoints,
      asked: SmallPoints,
      turns: Schema.Array(Schema.Array(Schema.Literals(["a", "b", "c"])).check(Schema.isMaxLength(2))).check(
        Schema.isMaxLength(12)
      )
    },
    ({ asked, source, turns }) => {
      const [from, to] = [pointsOf(source.take, unique(source.tools)), pointsOf(asked.take, unique(asked.tools))]

      if (ReplayEnv.covers(from, to)) expect(isSubset(to, from, sessionOf(turns))).toBe(true)
    }
  )

  const long = sessionOf(["a", null, "b", "a", null, "c", "a", null, "b", null, "a", null])

  it.each(
    [
      [["last"], [{ type: "sample", k: 0 }]],
      [[{ type: "sample", k: 1 }], [{ type: "sample", k: 2 }]],
      [[{ type: "sample", k: 3 }], ["all"]],
      [["all", ["a"]], ["all"]],
      [["all", ["a"]], ["all", ["a", "b"]]],
      [["all", "any"], ["all", "none"]],
      [["all", ["a"]], ["all", "any"]],
      [["last"], ["last", ["a"]]],
      [[{ type: "sample", k: 3 }, ["a"]], [{ type: "sample", k: 3 }]]
    ] as const
  )("refuses %j for %j, which a task can pick outside of", ([take, tools], [askedTake, askedTools]) => {
    const [source, asked] = [pointsOf(take, tools), pointsOf(askedTake, askedTools)]

    expect(ReplayEnv.covers(source, asked)).toBe(false)
    expect(isSubset(asked, source, long)).toBe(false)
  })

  it.each(
    [
      [["all"], ["all", ["a"]]],
      [["all", ["a", "b"]], [{ type: "sample", k: 1 }, ["b"]]],
      [["all", "any"], ["last", ["c"]]],
      [["all", "none"], [{ type: "sample", k: 0 }, "none"]],
      [[{ type: "sample", k: 3 }, ["a", "b"]], [{ type: "sample", k: 2 }, ["b", "a"]]],
      [["last", "any"], ["last", "any"]]
    ] as const
  )("covers %j for %j: the same turns, or fewer under `all`", ([take, tools], [askedTake, askedTools]) => {
    const [source, asked] = [pointsOf(take, tools), pointsOf(askedTake, askedTools)]

    expect(ReplayEnv.covers(source, asked)).toBe(true)
    expect(isSubset(asked, source, long)).toBe(true)
  })
})

const configWith = (episode: Schema.Json, required: ReadonlyArray<string> = []) =>
  decodeConfig({
    id: "replay",
    points: { take: "all" },
    episode,
    taskset: { fromBaseline: { rewards: { same_call: { scorer: "match" }, same_tools: { scorer: "same_tools" } } } },
    required
  })

const answerReply = Schema.decodeUnknownSync(Message.Assistant)({ role: "assistant", content: "dummy answer" })

const episodeOf = (
  config: ReplayEnv.Config,
  attempts: ReadonlyArray<ReplayEnv.Completed["attempt"]>,
  replies: ReadonlyArray<Message.Assistant> = [],
  subject: "production" | "candidate" = "candidate"
) =>
  ReplayEnv.episode(
    config,
    dataOf(conversation),
    attempts.map((attempt, i) => ({ attempt, reply: replies[i] ?? answerReply })),
    subject
  )

const checkedWith = (checks: Schema.Json) =>
  decodeConfig({
    id: "replay",
    points: { take: "all" },
    episode: { rewards: {}, metrics: { checks } },
    taskset: {
      fromBaseline: { rewards: { same_call: { scorer: "match" } } },
      criteria: {
        manners: {
          model: "dummy/judge",
          turns: { tools: ["dummy_tool"] },
          criteria: [{ name: "polite", text: "Dummy criterion.", choices: ["no", "partly", "yes"] }]
        }
      }
    }
  })

const check = (of: string, fields: Schema.JsonObject = {}) => checkedWith({ polite: { of, ...fields } })

describe("ReplayEnv.episode", () => {
  const points = ReplayEnv.points(configAt("all"), dataOf(conversation))

  const answered = (...polite: ReadonlyArray<number | "filtered" | "inapplicable">) =>
    polite.map((each, i) => {
      const score = Predicate.isNumber(each) ? each : null

      return {
        point: points[i]!,
        trace: Ids.TraceId.make(`dummy-attempt-${i}`),
        scores: Schema.decodeUnknownSync(Verifiers.Scores)({
          rewards: { same_call: { score: 1 }, manners: score === null ? null : { score } },
          metrics: { "manners/polite": score }
        }),
        skipped: each === "filtered" ? [Ids.ScorerName.make("manners")] : []
      }
    })

  const attemptsOf = (...rewards: ReadonlyArray<Schema.Json>) =>
    rewards.map((each, i) => ({
      point: points[i]!,
      trace: Ids.TraceId.make(`dummy-attempt-${i}`),
      scores: Schema.decodeUnknownSync(Verifiers.Scores)({ rewards: each, metrics: {} })
    }))

  const attempts = attemptsOf(
    { same_call: { score: 1 }, same_tools: { score: 1 } },
    { same_call: null, same_tools: null },
    { same_call: { score: 0 }, same_tools: { score: 0 } },
    { same_call: { score: 1 }, same_tools: { score: 1 } }
  )

  it("combines the attempts' scores into replies in its mode, leaving out attempts with none", () => {
    const cases = [[{}, 2 / 3], [{ mode: "mean" }, 2 / 3], [{ mode: "min" }, 0], [{ mode: "all-pass" }, 0]] as const

    for (const [replies, score] of cases) {
      expect(episodeOf(configWith({ rewards: { replies }, metrics: {} }), attempts).scores).toEqual({
        replies: score
      })
      expect(episodeOf(configWith({ rewards: {}, metrics: { replies } }), attempts).scores).toEqual({
        replies: score
      })
    }

    const passing = attemptsOf({ same_call: { score: 1 }, same_tools: { score: 1 } }, { same_call: null })
    expect(episodeOf(configWith({ rewards: { replies: { mode: "all-pass" } }, metrics: {} }), passing).scores)
      .toEqual({ replies: 1 })
  })

  it("scores no replies when none is configured or no attempt has a score", () => {
    expect(episodeOf(configWith({ rewards: {}, metrics: {} }), attempts).scores).toEqual({})

    const unscored = attemptsOf({ same_call: null, same_tools: null })
    expect(episodeOf(configWith({ rewards: { replies: {} }, metrics: {} }), unscored)).toEqual({
      scores: {},
      firstDivergence: null
    })
  })

  it("zeroes an attempt whose required reward scored below 1", () => {
    const halfway = attemptsOf({ same_call: { score: 0 }, same_tools: { score: 1 } })
    const episode = { rewards: { replies: {} }, metrics: {} }

    expect(episodeOf(configWith(episode), halfway).scores).toEqual({ replies: 0.5 })
    expect(episodeOf(configWith(episode, ["same_call"]), halfway).scores).toEqual({ replies: 0 })
    expect(episodeOf(configWith(episode, ["same_tools"]), halfway).scores).toEqual({ replies: 0.5 })
  })

  it("finds the first point whose attempt scored below 1, past attempts with no score", () => {
    const config = configWith({ rewards: {}, metrics: {} })

    expect(episodeOf(config, attempts).firstDivergence).toBe(5)
    expect(episodeOf(config, attempts.slice(0, 2)).firstDivergence).toBeNull()
    expect(episodeOf(config, []).firstDivergence).toBeNull()
  })

  describe("a check", () => {
    it("combines its scorer's scores at the trace's points by its mode, all-pass by default", () => {
      const trace = answered("filtered", 0.5, "inapplicable", 1)
      const cases = [[{}, 0], [{ mode: "mean" }, 0.75], [{ mode: "min" }, 0.5], [{ mode: "any" }, 1]] as const

      for (const [fields, score] of cases) {
        expect(episodeOf(check("manners/polite", fields), trace).scores).toEqual({ checks: { polite: score } })
        expect(episodeOf(check("manners", fields), trace).scores).toEqual({ checks: { polite: score } })
      }

      expect(episodeOf(check("same_call"), trace).scores).toEqual({ checks: { polite: 1 } })
    })

    it("leaves out a point where its scorer was filtered out and one where it answered n/a alike", () => {
      for (const mode of Score.Mode.literals) {
        const config = check("manners/polite", { mode })
        const scored = episodeOf(config, answered(0.5, 1)).scores

        expect(episodeOf(config, answered("filtered", 0.5, "inapplicable", 1)).scores).toEqual(scored)
        expect(episodeOf(config, answered("inapplicable", 0.5, "filtered", 1)).scores).toEqual(scored)
      }
    })

    it("scores `whenNone` in a trace whose points it scored at none of, and nothing in a trace with no point", () => {
      const cases = [[{}, null], [{ whenNone: "pass" }, 1], [{ whenNone: "fail" }, 0]] as const

      for (const [fields, score] of cases) {
        const config = check("manners/polite", fields)

        expect(episodeOf(config, answered("filtered", "inapplicable")).scores).toEqual({ checks: { polite: score } })
        expect(episodeOf(config, []).scores).toEqual({ checks: { polite: null } })
      }
    })

    it("has no score, whenNone or not, for a subject whose replies its scorer doesn't score", () => {
      const config = checkedWith({
        polite: { of: "manners/polite", whenNone: "fail" },
        same: { of: "same_call", whenNone: "fail" }
      })

      expect(episodeOf(config, answered(1), [], "production").scores).toEqual({ checks: { polite: 1 } })
      expect(episodeOf(config, answered(1)).scores).toEqual({ checks: { polite: 1, same: 1 } })
    })
  })

  describe("a `calls` check", () => {
    const calling = Schema.decodeUnknownSync(Message.Assistant)({
      role: "assistant",
      tool_calls: [{ id: "call_dummy", name: "get_order", arguments: "{}" }]
    })

    const called = (fields: Schema.JsonObject = {}) => checkedWith({ looks_up: { calls: ["get_order"], ...fields } })

    const trace = answered(1, 1, 1, 1)

    it("scores 1 where the reply calls one of its tools at a point where production did, and 0 where it doesn't", () => {
      expect(episodeOf(called(), trace, [calling, answerReply, calling, answerReply]).scores).toEqual({
        checks: { looks_up: 1 }
      })
      expect(episodeOf(called(), trace, [calling, calling, answerReply, answerReply]).scores).toEqual({
        checks: { looks_up: 0 }
      })
      expect(episodeOf(called({ mode: "any" }), trace, [calling, calling, answerReply, answerReply]).scores)
        .toEqual({ checks: { looks_up: 1 } })
      expect(episodeOf(called({ mode: "mean" }), trace, [calling, calling, answerReply, answerReply]).scores)
        .toEqual({ checks: { looks_up: 0.5 } })
    })

    it("scores `whenNone` in a trace where production called none of its tools at the points replied at", () => {
      const answers = [answered(1, 1, 1, 1)[1]!, answered(1, 1, 1, 1)[3]!]

      expect(episodeOf(called(), answers, [calling, calling]).scores).toEqual({ checks: { looks_up: null } })
      expect(episodeOf(called({ whenNone: "fail" }), answers).scores).toEqual({ checks: { looks_up: 0 } })
      expect(episodeOf(called({ whenNone: "fail" }), []).scores).toEqual({ checks: { looks_up: null } })
    })

    it("doesn't run for production, whose replies are the baseline's", () => {
      expect(episodeOf(called(), trace, [], "production").scores).toEqual({})
    })
  })
})

describe("ReplayEnv.toError", () => {
  const model = Ids.ModelId.make("dummy/model")

  const rejected = (status: number, message: string) =>
    new ClientRequest.ProduceError({
      model,
      reason: "Rejected",
      rejection: { status, error: { code: ObservedResponse.ErrorCode.make(String(status)), message } },
      cause: new Error("dummy secret detail")
    })

  it("names what failed and why, without its cause", () => {
    const cases: ReadonlyArray<readonly [ReplayEnv.Failure, ModelCall.Error]> = [
      [
        rejected(402, "Insufficient credits"),
        { type: "ProduceError", message: "Rejected: dummy/model: 402 Insufficient credits", status_code: 402 }
      ],
      [rejected(503, ""), { type: "ProduceError", message: "Rejected: dummy/model: 503", status_code: 503 }],
      [
        new ClientRequest.ProduceError({ model, reason: "KeyRequired", cause: new Error("dummy secret detail") }),
        { type: "ProduceError", message: "KeyRequired: dummy/model" }
      ],
      [
        new Verifiers.VerifierError({
          reason: "Unsupported",
          scorer: Ids.ScorerName.make("same_call"),
          cause: "dummy"
        }),
        { type: "VerifierError", message: "Unsupported: same_call" }
      ],
      [
        new TraceBodies.BodyError({ reason: "Unavailable", cause: "dummy" }),
        { type: "TraceBodyError", message: "Unavailable" }
      ],
      [
        new TrialSink.SinkError({ reason: "Overloaded", cause: "dummy" }),
        { type: "TrialSinkError", message: "Overloaded" }
      ]
    ]

    for (const [failure, error] of cases) expect(ReplayEnv.toError(failure)).toEqual(error)
  })
})

describe("ReplayEnv.defectError", () => {
  it("names a defect by its message, or else its name, and never carries its stack", () => {
    const cases = [
      [new TypeError("dummy bug"), "dummy bug"],
      [new RangeError(), "RangeError"],
      ["dummy failure", "dummy failure"],
      [{ dummy: true }, "unknown"]
    ] as const

    for (const [defect, message] of cases) {
      expect(ReplayEnv.defectError(Cause.die(defect))).toEqual({ type: "Defect", message })
    }
  })
})

// Verifiers writes `env` and `is_timeout` at their defaults and its computed token counts on every episode line, and
// reads them back without them:
// https://github.com/PrimeIntellect-ai/verifiers/blob/ebb526dfb715fadb2b91405535503e2d4bb6a6c3/verifiers/v1/episode.py#L87-L141
const written = (line: Readonly<Record<string, Schema.Json>>) => {
  const {
    env: _env,
    is_timeout: _timeout,
    num_input_tokens: _in,
    num_output_tokens: _out,
    num_total_tokens: _total,
    ...rest
  } = line

  return rest
}

const agentOf = (fixture: (typeof exportEpisodes.cases)[number]) => fixture.attempts[0]?.trace.agent.name ?? "agent"

const decodeCalls = Schema.decodeUnknownSync(Schema.Array(JudgeCall.JudgeCall))

describe("ReplayEnv.toEpisode", () => {
  const encode = Schema.encodeSync(Episode.Episode)

  const exported = exportEpisodes.cases.map((fixture) => {
    const calls = new Map<Ids.JudgeCallId, JudgeCall.JudgeCall>()
    const traces = new Map<Ids.TraceId, Trace.Trace>()

    const stored = (call: JudgeCall.JudgeCall) => {
      const id = Ids.JudgeCallId.make(`00000000-0000-4000-8000-${String(calls.size).padStart(12, "0")}`)
      calls.set(id, call)

      return id
    }

    const attempts = fixture.attempts.map(({ index, trace, rewards, metrics, judge_calls }) => {
      const id = Ids.TraceId.make(`dummy-attempt-${index}`)
      traces.set(id, trace)

      return {
        point: ReplayTask.pointAt(fixture.task, index),
        trace: id,
        scores: { rewards, metrics, judgeCalls: judge_calls.length === 0 ? undefined : judge_calls.map(stored) }
      }
    })

    const result: ReplayEnv.EpisodeResult = {
      id: fixture.result,
      runId: fixture.run,
      outcome: {
        attempts,
        scores: fixture.scores,
        firstDivergence: null,
        errors: fixture.errors ?? undefined,
        judgeCalls: fixture.trajectory_call === null ? undefined : [stored(fixture.trajectory_call)]
      }
    }

    const task = { data: fixture.task, config: ReplayEnv.taskConfig(fixture.config.taskset) }

    return {
      fixture,
      episode: ReplayEnv.toEpisode(fixture.config, task, result, traces, calls, agentOf(fixture)),
      under: (config: ReplayEnv.Config, scores: ReplayEnv.EpisodeScores) =>
        ReplayEnv.toEpisode(
          config,
          task,
          { ...result, outcome: { ...result.outcome, scores } },
          traces,
          calls,
          agentOf(fixture)
        )
    }
  })

  it("encodes each trial as the episode verifiers records and writes for it, apart from the defaults it computes", () => {
    expect(exported.length).toBeGreaterThan(0)

    for (const { fixture, episode } of exported) {
      expect({ name: fixture.name, episode: encode(episode) }).toStrictEqual({
        name: fixture.name,
        episode: written(fixture.episode)
      })
    }
  })

  it("weighs each trace's rewards so its verifiers reward is the attempt's score, for unequal weights and for an attempt a required reward zeroed", () => {
    const { fixture, episode } = exported[0]!
    const scores = fixture.attempts.map((attempt) => Score.attempt(attempt, fixture.config.required))

    expect(scores).toEqual([0.8, 0])
    expect(episode.traces?.map((trace) => Trace.reward(trace))).toEqual(
      scores.map((score) => expect.closeTo(score ?? 0))
    )
  })

  it("puts each judge call on the trace it scored, and the trajectory judge's on the last trace only", () => {
    const { episode } = exported[0]!

    expect(episode.traces?.map(({ info }) => decodeCalls(info?.judge_calls).map(({ name }) => name))).toEqual([
      ["good_step"],
      ["right_answer", "trajectory"]
    ])
  })

  it("is ok exactly when the trial didn't fail, and carries its errors", () => {
    expect(exported.map(({ episode: { ok, errors } }) => ({ ok, errors }))).toEqual([
      { ok: true, errors: [] },
      { ok: false, errors: [{ type: "ProduceError", message: "Rejected: dummy/candidate" }] },
      { ok: true, errors: [] }
    ])
  })

  it("records each check as a metric on every trace, under its name, null where it has no score", () => {
    const { fixture, under } = exported[0]!
    const encoded = Schema.encodeSync(ReplayEnv.Config)(fixture.config)

    const config = Schema.decodeUnknownSync(ReplayEnv.Config)({
      ...encoded,
      episode: {
        rewards: { ...encoded.episode.rewards, checks: { steps_hold: { of: "good_step" } } },
        metrics: { ...encoded.episode.metrics, checks: { answers_hold: { of: "right_answer" } } }
      }
    })

    const [steps, answers] = [Ids.ScorerName.make("steps_hold"), Ids.ScorerName.make("answers_hold")]
    const episode = under(config, { ...fixture.scores, checks: { [steps]: Score.Score.make(1) } })

    expect(episode.traces?.map(({ metrics }) => [metrics?.[steps], metrics?.[answers]])).toEqual([[1, null], [1, null]])
  })

  it("records a criteria group's criteria as metrics under it, and zeroes the trace a required criterion failed", () => {
    const { episode, fixture } = exported[2]!

    expect(fixture.config.required).toEqual(["manners/confirms"])
    expect(episode.traces?.map(({ metrics }) => metrics)).toEqual([
      { "manners/confirms": 0.5, "manners/polite": 0 },
      { "manners/confirms": null, "manners/polite": 1 }
    ])
    expect(episode.traces?.map((trace) => Trace.reward(trace))).toEqual([0, 1])
  })
})

describe("ReplayEnv.judgeCalls", () => {
  const data = dataOf(conversation)

  const turns = ReplayTask.turnsOf([
    { summary: { role: "system" }, preview: Option.none(), called: [] },
    ...data.messages.map(NodeSummary.summarized)
  ])

  const judging = (take: Schema.Json, maxPoints: number) =>
    decodeConfig({
      id: "replay",
      points: { take },
      taskset: {
        fromBaseline: {
          judges: { right_answer: { scorer: "equivalence", model: "dummy/judge", turns: { final: true } } }
        },
        criteria: {
          manners: {
            model: "dummy/judge",
            turns: { tools: ["get_order"] },
            criteria: [{ name: "confirms", text: "Dummy criterion." }, { name: "polite", text: "Dummy." }],
            perCall: 1,
            askTwice: true
          },
          tone: {
            model: "dummy/judge",
            turns: { on: "baseline", tools: "none" },
            criteria: [{ name: "warm", text: "Dummy criterion." }]
          }
        }
      },
      episode: { rewards: { trajectory: { model: "dummy/judge", maxPoints } }, metrics: {} }
    })

  it("reads the turns a task's path holds, after the system message it opens with, by index and the tools each called", () => {
    expect(turns).toStrictEqual([
      { index: 1, tools: ["get_order"] },
      { index: 3, tools: [] },
      { index: 5, tools: ["get_order"] },
      { index: 7, tools: [] }
    ])
  })

  it("counts a candidate's calls at the points its judges' turns pick, and apart those that depend on what it replies", () => {
    expect(ReplayEnv.judgeCalls(judging("all", 4), "candidate", { key: data.key, turns })).toStrictEqual({
      certain: 4,
      byReplies: 24
    })
    expect(ReplayEnv.judgeCalls(judging("all", 3), "candidate", { key: data.key, turns })).toStrictEqual({
      certain: 3,
      byReplies: 24
    })
    expect(ReplayEnv.judgeCalls(judging("last", 4), "candidate", { key: data.key, turns })).toStrictEqual({
      certain: 3,
      byReplies: 6
    })
  })

  it("counts production's at the recorded turns, its criteria groups' alone, a third ask where two answers may differ apart", () => {
    expect(ReplayEnv.judgeCalls(judging("all", 4), "production", { key: data.key, turns })).toStrictEqual({
      certain: 10,
      byReplies: 4
    })
  })

  it("counts at the points a sample picks, as the run picks them", () => {
    const long = sessionOf(Array.from({ length: 12 }, (_, i) => (i % 3 === 0 ? null : "get_order")))
    const sampled = judging({ type: "sample", k: 3 }, 10)
    const texts = ReplayEnv.points(sampled, long).filter(({ reference }) => reference.kind === "text")

    const counted = ReplayEnv.judgeCalls(sampled, "production", {
      key: long.key,
      turns: ReplayTask.turnsOf([
        { summary: { role: "system" }, preview: Option.none(), called: [] },
        ...long.messages.map(NodeSummary.summarized)
      ])
    })

    expect(counted).toStrictEqual({ certain: texts.length + 4 * (5 - texts.length), byReplies: 2 * (5 - texts.length) })
  })

  it("counts none in a task with no point", () => {
    expect(ReplayEnv.judgeCalls(judging("all", 4), "candidate", { key: data.key, turns: [] })).toStrictEqual({
      certain: 0,
      byReplies: 0
    })
  })
})

describe("ReplayEnv.run with inline saved replies", () => {
  it.effect("rescores inline saved replies over TraceBodies.layerInline without calling TraceBodies.reply", () =>
    Effect.gen(function*() {
      const data = dataOf(conversation.slice(0, 4))

      const config = decodeConfig({
        id: "replay",
        points: { take: "last" },
        episode: { rewards: {}, metrics: {} },
        taskset: { fromBaseline: { rewards: { same_tools: { scorer: "same_tools" } } } }
      })

      const [point] = ReplayEnv.points(config, data)
      const traceId = Ids.TraceId.make("00000001-0000-4000-8000-000000000001")
      const model = Ids.ModelId.make("dummy/candidate")

      const replier = ReplayEnv.Replier.cases.saved.make({
        outcome: {
          attempts: [{ point: point!, trace: traceId, scores: { rewards: {}, metrics: {} } }],
          scores: {},
          firstDivergence: null
        },
        replies: [{
          trace: traceId,
          call: { model, finish_reason: "stop" },
          reply: { role: "assistant", content: "dummy inline saved reply" }
        }]
      })

      const pure = Scorers.layer().pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            TestModelClient.layerScripted([]),
            TraceBodies.layerInline,
            TrialSink.layerNoop.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
            SecureRandom.layerWebCrypto
          )
        )
      )

      const { failures, outcome } = yield* ReplayEnv.run(
        config,
        { data, config: ReplayEnv.taskConfig(config.taskset) },
        recordedOf(data),
        replier,
        Ids.Bytes.make(1_000)
      ).pipe(Effect.provide(pure))

      expect(failures).toEqual([])
      expect(outcome).not.toHaveProperty("errors")
      expect(outcome.attempts).toHaveLength(1)
      expect(outcome.attempts[0]?.trace).toBe(traceId)
    }))
})

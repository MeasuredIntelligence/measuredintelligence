import { describe, expect, it } from "@effect/vitest"
import {
  Env,
  Ids,
  JudgeConfig,
  RewardFunctionConfig,
  Sampling,
  Scorers,
  ScoringCheck
} from "@measuredintelligence/evals-core"
import { EnvConfigs } from "@measuredintelligence/evals-core/testing"
import { Effect, Equal, Formatter, Option, Predicate, Result, Schema, SchemaAST } from "effect"

const referenceJudgeDump = {
  base_url: "https://api.pinference.ai/api/v1",
  api_key_var: "PRIME_API_KEY",
  headers: {},
  headers_from_env: {},
  timeout: { connect: 30, read: null, write: null, pool: null },
  id: "reference",
  name: "",
  weight: 1,
  model: "openai/gpt-5.6-luna",
  sampling: { temperature: null, top_p: null, reasoning_effort: null, max_tokens: null },
  prompt: null,
  answer_field: "answer",
  question_field: "",
  view: "last_reply",
  choices: ["yes", "no"]
}

const equivalenceJudge = { scorer: "equivalence", model: "openai/gpt-5.6-luna", weight: 1 }

const trajectoryJudge = { model: "openai/gpt-5.6-luna", maxPoints: 60 }

const fixtures = {
  singleTurn: {
    id: "replay",
    points: { take: "last" },
    episode: { rewards: {}, metrics: {} },
    taskset: {
      fromBaseline: {
        rewards: { same_call: { scorer: "match" } },
        metrics: {},
        judges: { equivalent: equivalenceJudge }
      }
    }
  },
  shortWorkflow: {
    id: "replay",
    points: { take: "all" },
    episode: { rewards: { replies: { mode: "all-pass" } }, metrics: { trajectory: trajectoryJudge } },
    taskset: {
      fromBaseline: {
        rewards: { same_call: { scorer: "match_ordered", weight: 1 } },
        metrics: {},
        judges: {
          equivalent: { ...equivalenceJudge, turns: { tools: "none", final: true }, guidance: "Same clauses." }
        }
      }
    },
    required: ["same_call"]
  },
  longAgent: {
    id: "replay",
    points: { take: { type: "sample", k: 8 } },
    episode: { rewards: { trajectory: { ...trajectoryJudge, guidance: "Stops only once done." } }, metrics: {} },
    taskset: { fromBaseline: { rewards: {}, metrics: { match: { scorer: "same_tools" } }, judges: {} } }
  }
}

const decode = Schema.decodeUnknownSync(Env.EnvConfig)

const decodeBody = (input: Schema.Json) => Schema.decodeUnknownSync(Env.EnvConfig)(input, { onExcessProperty: "error" })

const encode = Schema.encodeSync(Env.EnvConfig)

const withBaseline = (fromBaseline: Schema.JsonObject) => ({ ...fixtures.singleTurn, taskset: { fromBaseline } })

const withJudge = (judge: Schema.JsonObject) => ({
  ...fixtures.singleTurn,
  taskset: { fromBaseline: { ...fixtures.singleTurn.taskset.fromBaseline, judges: { equivalent: judge } } }
})

const groupOf = (criteria: Schema.Json, fields: Schema.JsonObject = {}) => ({
  model: "dummy/judge",
  criteria,
  ...fields
})

const criterion = { name: "confirms", text: "Dummy criterion." }

const withCriteria = (criteria: Schema.Json = [criterion], fields: Schema.JsonObject = {}) => ({
  ...fixtures.singleTurn,
  taskset: { criteria: { manners: groupOf(criteria, fields) } }
})

const issuePaths = (input: Schema.Json) => {
  const decoded = ScoringCheck.decode(input)

  return Result.isFailure(decoded) ? decoded.failure.issues.map(({ path }) => path) : []
}

const checked = (rewards: Schema.JsonObject, metrics: Schema.JsonObject = {}) =>
  issuePaths({
    ...withCriteria(),
    taskset: { ...withCriteria().taskset, fromBaseline: fixtures.singleTurn.taskset.fromBaseline },
    episode: { rewards: { checks: rewards }, metrics: { checks: metrics } }
  })

const withTrajectory = (context: Schema.JsonObject) => ({
  ...fixtures.longAgent,
  episode: { rewards: { trajectory: { ...trajectoryJudge, context } }, metrics: {} }
})

describe("Env.EnvConfig", () => {
  it("decodes each workload shape, and encodes it to a config that decodes to the same value", () => {
    for (const fixture of Object.values(fixtures)) {
      const config = decodeBody(fixture)
      expect(decodeBody(encode(config))).toEqual(config)
    }
  })

  it("decodes a sparse config to every key, with its default or null, and encodes it whole", () => {
    const sparse = {
      id: "replay",
      points: { take: "all" },
      episode: { rewards: { replies: {} }, metrics: { trajectory: { model: "dummy/judge" } } },
      taskset: {
        fromBaseline: {
          rewards: { same_call: { scorer: "match" } },
          judges: { right_answer: { scorer: "equivalence", model: "dummy/judge" } }
        }
      }
    }

    const whole = {
      id: "replay",
      points: { tools: null, take: "all" },
      episode: {
        rewards: { replies: { mode: "mean" }, trajectory: null, checks: {} },
        metrics: {
          replies: null,
          trajectory: {
            model: "dummy/judge",
            reasoningEffort: null,
            maxPoints: null,
            guidance: null,
            context: { maxChars: 8000, tools: "called" },
            askTwice: false
          },
          checks: {}
        }
      },
      taskset: {
        fromBaseline: {
          rewards: { same_call: { scorer: "match", weight: 1 } },
          metrics: {},
          judges: {
            right_answer: {
              scorer: "equivalence",
              model: "dummy/judge",
              reasoningEffort: null,
              weight: 1,
              turns: { tools: null, final: null, on: "reply" },
              guidance: null,
              context: { messages: 20, maxChars: 8000, tools: "called" },
              askTwice: false
            }
          }
        },
        criteria: {}
      },
      required: []
    }

    const config = decodeBody(sparse)
    expect(config).toEqual(whole)
    expect(encode(config)).toEqual(whole)
    expect(decodeBody(encode(config))).toEqual(config)
    expect(decodeBody({ ...sparse, episode: { rewards: {}, metrics: {} }, taskset: {} }).taskset).toEqual({
      fromBaseline: { rewards: {}, metrics: {}, judges: {} },
      criteria: {}
    })
  })

  it("decodes a criteria group to its whole shape, each key a group or criterion leaves out at its default", () => {
    const config = decodeBody(
      withCriteria([criterion, {
        ...criterion,
        name: "polite",
        choices: ["no", "partly", "yes"],
        notApplicable: "Dummy: it doesn't apply."
      }])
    )

    expect(config.taskset.criteria).toEqual({
      manners: {
        model: "dummy/judge",
        reasoningEffort: null,
        weight: 1,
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
            text: "Dummy criterion.",
            weight: 1,
            choices: ["no", "partly", "yes"],
            meanings: {},
            notApplicable: "Dummy: it doesn't apply."
          }
        ],
        askTwice: false
      }
    })
    expect(decodeBody(encode(config))).toEqual(config)
  })

  it("rejects a criteria group without criteria, and a criterion without text, or with fewer than two choices or one twice", () => {
    expect(() => decodeBody(withCriteria())).not.toThrow()
    expect(() => decodeBody(withCriteria([]))).toThrow()
    expect(() => decodeBody(withCriteria([{ ...criterion, text: "" }]))).toThrow()
    expect(() => decodeBody(withCriteria([{ ...criterion, choices: ["yes"] }]))).toThrow()
    expect(() => decodeBody(withCriteria([{ ...criterion, choices: ["no", "yes", "no"] }]))).toThrow()
    expect(() => decodeBody(withCriteria([criterion], { perCall: 0 }))).toThrow()
    expect(() => decodeBody(withCriteria([criterion], { guidance: "Dummy guidance." }))).toThrow()
    expect(() => decodeBody(withCriteria([{ ...criterion, notApplicable: "" }]))).toThrow()
    expect(() => decodeBody(withCriteria([criterion], { notApplicable: true }))).toThrow()
  })

  it("reports a meaning for anything but one of its criterion's choices at its key", () => {
    const meant = withCriteria([{ ...criterion, choices: ["no", "partly", "yes"], meanings: { partly: "Dummy." } }])
    expect(issuePaths(meant)).toEqual([])

    expect(issuePaths(withCriteria([{ ...criterion, meanings: { maybe: "Dummy meaning.", yes: "Dummy." } }])))
      .toEqual(["taskset.criteria.manners.criteria[0].meanings.maybe"])
  })

  it("rejects two criteria of one name in a group, at the later, and a group whose criteria weigh nothing, at each weight", () => {
    expect(issuePaths(withCriteria([criterion, { ...criterion, text: "Dummy other criterion." }]))).toEqual([
      "taskset.criteria.manners.criteria[1].name"
    ])
    expect(issuePaths(withCriteria([{ ...criterion, weight: 0 }, { ...criterion, name: "polite", weight: 0 }])))
      .toEqual(["taskset.criteria.manners.criteria[0].weight", "taskset.criteria.manners.criteria[1].weight"])
    expect(issuePaths(withCriteria([{ ...criterion, weight: 0 }, { ...criterion, name: "polite" }]))).toEqual([])
  })

  it("rejects a choice \"n/a\", the judge's answer where a criterion doesn't apply, at its index, whether or not it says when", () => {
    const choices = { ...criterion, choices: ["no", Scorers.NOT_APPLICABLE, "yes"] }

    expect(issuePaths(withCriteria([choices]))).toEqual(["taskset.criteria.manners.criteria[0].choices[1]"])
    expect(issuePaths(withCriteria([{ ...choices, notApplicable: "Dummy: it doesn't apply." }]))).toEqual([
      "taskset.criteria.manners.criteria[0].choices[1]"
    ])
  })

  it("survives structuredClone (DO RPC, queues, KV)", () => {
    for (const fixture of Object.values(fixtures)) {
      const config = decode(fixture)
      expect(decode(structuredClone(config))).toEqual(config)
    }
  })

  it("selects the Env kind by id", () => {
    const config = decode(fixtures.shortWorkflow)
    expect(Env.EnvConfig.guards.replay(config)).toBe(true)
    expect(() => decode({ ...fixtures.shortWorkflow, id: "rollout" })).toThrow()
  })

  it("names only the scorers we have", () => {
    const base = fixtures.singleTurn
    const fromBaseline = base.taskset.fromBaseline
    const rewards = { same_call: { scorer: "my_pkg.match" } }
    expect(() => decode({ ...base, taskset: { fromBaseline: { ...fromBaseline, rewards } } })).toThrow()
    expect(() => decode(withJudge({ ...equivalenceJudge, scorer: "reference" }))).toThrow()
  })

  it("as a request body, rejects a mirror's fields and any misspelt key", () => {
    expect(() => decodeBody(withJudge({ ...equivalenceJudge, base_url: "https://judge.test/api/v1" }))).toThrow()
    expect(() => decodeBody(withJudge({ ...equivalenceJudge, prompt: "judges/mine.txt" }))).toThrow()
    expect(() => decodeBody(withJudge({ ...equivalenceJudge, turns: { fianl: true } }))).toThrow()
    expect(() => decodeBody({ ...fixtures.singleTurn, postions: "all" })).toThrow()
  })

  it("selects the points it replays by `tools`, then `take`, with one spelling for each selection", () => {
    const points = { tools: ["escalate_to_human"], take: "all" }
    expect(decodeBody({ ...fixtures.singleTurn, points }).points).toEqual(points)
    expect(decodeBody({ ...fixtures.singleTurn, points: { take: "last" } }).points).toEqual({
      tools: null,
      take: "last"
    })

    expect(() => decodeBody({ ...fixtures.singleTurn, points: "all" })).toThrow()
    expect(() => decodeBody({ ...fixtures.singleTurn, turns: { tools: ["escalate_to_human"] } })).toThrow()
    expect(() => decodeBody(withJudge({ ...equivalenceJudge, turns: { kinds: ["text"] } }))).toThrow()
    expect(() => decodeBody({ ...fixtures.singleTurn, points: { take: "all", final: true } })).toThrow()
  })

  it("matches a judge's or group's `tools` on the reply unless it names the baseline, and `points` on the baseline alone", () => {
    const turns = (judge: Schema.JsonObject) =>
      decodeBody(withJudge(judge)).taskset.fromBaseline.judges[Ids.ScorerName.make("equivalent")]?.turns

    const tools = ["escalate_to_human"]

    expect(turns({ ...equivalenceJudge, turns: { tools } })).toEqual({ tools, final: null, on: "reply" })
    expect(turns({ ...equivalenceJudge, turns: { tools, on: "baseline" } })).toEqual({
      tools,
      final: null,
      on: "baseline"
    })
    expect(decodeBody(withCriteria([criterion])).taskset.criteria[Ids.ScorerName.make("manners")]?.turns.on).toEqual(
      "reply"
    )

    expect(() => decode(withJudge({ ...equivalenceJudge, turns: { tools, on: "either" } }))).toThrow()
    expect(() => decodeBody({ ...fixtures.singleTurn, points: { tools, take: "all", on: "reply" } })).toThrow()
  })

  it("rejects `tools` naming no tool, one tool twice, or a value that isn't a list, \"any\" or \"none\"", () => {
    for (const tools of [[], ["escalate_to_human", "escalate_to_human"], "some"]) {
      expect(() => decode({ ...fixtures.singleTurn, points: { tools, take: "all" } })).toThrow()
      expect(() => decode(withJudge({ ...equivalenceJudge, turns: { tools } }))).toThrow()
    }
  })

  it("takes a judge's context showing no session, some of it or all of it, and rejects a negative count, a cap at no character or tools it doesn't know", () => {
    for (const messages of [0, 1, null]) {
      expect(() => decode(withJudge({ ...equivalenceJudge, context: { messages, maxChars: null } }))).not.toThrow()
      expect(() => decode(withCriteria([criterion], { context: { messages } }))).not.toThrow()
    }

    expect(() => decode(withJudge({ ...equivalenceJudge, context: { messages: -1 } }))).toThrow()
    expect(() => decode(withJudge({ ...equivalenceJudge, context: { maxChars: 0 } }))).toThrow()
    expect(() => decode(withJudge({ ...equivalenceJudge, context: { tools: "dummy" } }))).toThrow()
  })

  it("caps the trajectory judge's messages, rejecting a cap at no character, tools it doesn't know and a window, which it doesn't have", () => {
    expect(decodeBody(withTrajectory({ maxChars: null })).episode.rewards.trajectory?.context).toEqual({
      maxChars: null,
      tools: "called"
    })
    expect(() => decodeBody(withTrajectory({ maxChars: 0 }))).toThrow()
    expect(() => decodeBody(withTrajectory({ tools: "dummy" }))).toThrow()
    expect(() => decodeBody(withTrajectory({ messages: 5 }))).toThrow()
  })

  it("rejects one name in two of rewards, metrics and judges, at the later one", () => {
    const fromBaseline = {
      rewards: { same_call: { scorer: "match" } },
      metrics: { same_call: { scorer: "same_tools" } },
      judges: { same_call: equivalenceJudge }
    }

    const issues = Schema.decodeUnknownExit(Env.EnvConfig)({ ...fixtures.singleTurn, taskset: { fromBaseline } })
    expect(String(issues)).toMatch(/\["taskset"\]\["fromBaseline"\]\["metrics"\]\["same_call"\]/)
    expect(String(issues)).toMatch(/\["taskset"\]\["fromBaseline"\]\["judges"\]\["same_call"\]/)
    expect(String(issues)).not.toMatch(/\["rewards"\]\["same_call"\]/)
  })

  it("rejects a criteria group, or a criterion's metric, sharing another scorer's name, at the criteria group", () => {
    const shared = {
      ...fixtures.singleTurn,
      taskset: {
        ...fixtures.singleTurn.taskset,
        fromBaseline: {
          ...fixtures.singleTurn.taskset.fromBaseline,
          metrics: { "manners/confirms": { scorer: "same_tools" } }
        },
        criteria: { same_call: groupOf([criterion]), manners: groupOf([criterion]) }
      }
    }

    expect(issuePaths(shared)).toEqual([
      "taskset.criteria.same_call",
      "taskset.criteria.manners.criteria[0].name"
    ])
  })

  it("rejects a reply scorer named after an episode scorer", () => {
    const episodeScope = /names an `episode` scorer/

    expect(() => decode(withBaseline({ rewards: { replies: { scorer: "match" } } }))).toThrow(episodeScope)
    expect(() => decode(withBaseline({ metrics: { trajectory: { scorer: "same_tools" } } }))).toThrow(episodeScope)
    expect(() => decode(withBaseline({ judges: { replies: equivalenceJudge } }))).toThrow(episodeScope)
    expect(() => decode({ ...fixtures.singleTurn, taskset: { criteria: { trajectory: groupOf([criterion]) } } }))
      .toThrow(episodeScope)
    expect(() => decode(withBaseline({ rewards: { same_replies: { scorer: "match" } } }))).not.toThrow()
  })

  it("rejects an episode scorer that is both a reward and a metric", () => {
    const base = fixtures.shortWorkflow
    expect(() =>
      decode({ ...base, episode: { rewards: { replies: {} }, metrics: { replies: {}, trajectory: trajectoryJudge } } })
    ).toThrow(/either a reward or a metric/)
  })

  it("treats an episode scorer set to null as not running, not as both a reward and a metric", () => {
    const episode = {
      rewards: { replies: { mode: "all-pass" }, trajectory: null },
      metrics: { replies: null, trajectory: trajectoryJudge }
    }

    expect(() => decode({ ...fixtures.shortWorkflow, episode })).not.toThrow()
  })

  it("decodes a check to its whole shape, all-pass with no score where its scorer has none by default", () => {
    const config = decodeBody({
      ...fixtures.singleTurn,
      episode: { rewards: { checks: { same: { of: "same_call" } } }, metrics: {} }
    })

    expect(config.episode.rewards.checks).toMatchObject({ same: { of: "same_call", mode: "all-pass", whenNone: null } })
    expect(Object.values(config.episode.rewards.checks).map((check) => check._tag)).toEqual(["of"])
    expect(config.episode.metrics.checks).toEqual({})
    expect(() => decodeBody({ ...fixtures.singleTurn, episode: { rewards: {}, metrics: { checks: { same: {} } } } }))
      .toThrow()
    expect(() =>
      decodeBody({
        ...fixtures.singleTurn,
        episode: { rewards: {}, metrics: { checks: { same: { of: "same_call", whenNone: "skip" } } } }
      })
    ).toThrow()
  })

  it("decodes a `calls` check to its whole shape, and refuses one naming no tool, a tool twice, or a scorer too", () => {
    const config = decodeBody({
      ...fixtures.singleTurn,
      episode: { rewards: {}, metrics: { checks: { looks_up: { calls: ["get_order"] } } } }
    })

    expect(config.episode.metrics.checks).toMatchObject({
      looks_up: { calls: ["get_order"], mode: "all-pass", whenNone: null }
    })
    expect(Object.values(config.episode.metrics.checks).map((check) => check._tag)).toEqual(["calls"])
    expect(encode(config).episode.metrics.checks).toEqual({
      looks_up: { calls: ["get_order"], mode: "all-pass", whenNone: null }
    })

    for (
      const looks_up of [{ calls: [] }, { calls: ["get_order", "get_order"] }, {
        calls: ["get_order"],
        of: "same_call"
      }]
    ) {
      expect(() => decodeBody({ ...fixtures.singleTurn, episode: { rewards: {}, metrics: { checks: { looks_up } } } }))
        .toThrow()
    }
  })

  it("reports each check's own mistake, not only the first's, in the form its keys name", () => {
    expect(checked({ a: { of: "same_call", mode: "dummy" }, b: { of: "" } }).toSorted()).toEqual([
      "episode.rewards.checks.a.mode",
      "episode.rewards.checks.b.of"
    ])
    expect(checked({ a: { calls: ["get_order"], whenNone: "dummy" }, b: { calls: [] } }).toSorted()).toEqual([
      "episode.rewards.checks.a.whenNone",
      "episode.rewards.checks.b.calls[0]"
    ])

    const both = ScoringCheck.decode({
      ...fixtures.singleTurn,
      episode: { rewards: { checks: { a: { of: "same_call", calls: ["get_order"] } } }, metrics: {} }
    })

    expect(Result.isFailure(both) ? both.failure.issues : []).toEqual([{
      path: "episode.rewards.checks.a",
      message: "A check has `of` or `calls`, not both: split it into two checks"
    }])
    expect(checked({ a: {} }).toSorted()).toEqual(["episode.rewards.checks.a.calls", "episode.rewards.checks.a.of"])
  })

  it("rejects a check of no reply scorer, one named like a reply or episode scorer, or under rewards and metrics, at each", () => {
    expect(
      checked({
        a: { of: "same_call" },
        b: { of: "equivalent" },
        c: { of: "manners" },
        d: { of: "manners/confirms" }
      })
    ).toEqual([])
    expect(checked({ a: { of: "equivalence" }, b: { of: "confirms" } })).toEqual([
      "episode.rewards.checks.a.of",
      "episode.rewards.checks.b.of"
    ])
    expect(checked({ same_call: { of: "manners" } }, { "manners/confirms": { of: "manners" } })).toEqual([
      "episode.rewards.checks.same_call",
      "episode.metrics.checks[\"manners/confirms\"]"
    ])
    expect(checked({ replies: { of: "manners" } }, { trajectory: { of: "manners" } })).toEqual([
      "episode.rewards.checks.replies",
      "episode.metrics.checks.trajectory"
    ])
    expect(checked({ polite: { of: "manners" } }, { polite: { of: "same_call" } })).toEqual([
      "episode.metrics.checks.polite"
    ])
  })

  it("rejects a trajectory scorer without its judge model", () => {
    const base = fixtures.longAgent
    expect(() => decode({ ...base, episode: { rewards: { trajectory: {} }, metrics: {} } })).toThrow()
  })

  it("rejects replies without attempt-scope rewards, judges or criteria groups to compute it from", () => {
    const base = { ...fixtures.shortWorkflow, required: [] }
    const repliesFrom = (fromBaseline: Schema.JsonObject) => () => decode({ ...base, taskset: { fromBaseline } })
    const none = /`replies` combines the reply scores, and no `taskset` reward, judge or criteria group/

    expect(repliesFrom({})).toThrow(none)
    expect(issuePaths({ ...base, taskset: {} })).toEqual(["taskset"])
    expect(() => decode({ ...base, taskset: {} })).toThrow(none)
    expect(repliesFrom({ metrics: { same_call: { scorer: "match" } } })).toThrow(none)
    expect(repliesFrom({ rewards: { same_call: { scorer: "match" } } })).not.toThrow()
    expect(repliesFrom({ judges: { equivalent: equivalenceJudge } })).not.toThrow()
    expect(() => decode({ ...base, taskset: { criteria: { manners: groupOf([criterion]) } } })).not.toThrow()
    expect(() => decode({ ...base, episode: { rewards: {}, metrics: {} }, taskset: {} })).not.toThrow()
  })

  it("requires only rewards, judges, criteria groups and criteria the attempt-scope scorers record, by the name they record under", () => {
    const base = fixtures.shortWorkflow
    const notRecorded = /not a `fromBaseline` reward or judge, a criteria group or a criterion/
    expect(() => decode({ ...base, required: ["same_call", "equivalent"] })).not.toThrow()
    expect(() => decode({ ...base, required: ["equivalence"] })).toThrow(notRecorded)
    const longAgent = fixtures.longAgent
    expect(() => decode({ ...longAgent, required: ["match"] })).toThrow(notRecorded)
    const graded = { ...longAgent, taskset: { ...longAgent.taskset, criteria: { manners: groupOf([criterion]) } } }
    expect(() => decode({ ...graded, required: ["manners", "manners/confirms"] })).not.toThrow()
    expect(() => decode({ ...graded, required: ["confirms"] })).toThrow(notRecorded)
  })

  it("accepts a weight from 0 to 1000 on a reward or a judge, so an attempt's score stays within [0, 1]", () => {
    const [zero, most, negative, over] = [0, 1000, -1, 1001].map((weight) => ({
      ...fixtures.singleTurn,
      taskset: {
        fromBaseline: {
          rewards: { same_call: { scorer: "match", weight } },
          judges: { equivalent: { ...equivalenceJudge, weight } }
        }
      }
    }))

    expect(() => decode(zero)).not.toThrow()
    expect(() => decode(most)).not.toThrow()
    expect(() => decode(negative)).toThrow()
    expect(() => decode(over)).toThrow()
  })

  it("rejects an unknown points value and a negative sample size", () => {
    const base = fixtures.singleTurn
    expect(() => decode({ ...base, points: { take: "first" } })).toThrow()
    expect(() => decode({ ...base, points: { take: { type: "sample", k: -1 } } })).toThrow()
  })

  it.effect.prop("round-trips through its encoding", [EnvConfigs.configs], ([config]) =>
    Effect.gen(function*() {
      const encoded = yield* Schema.encodeEffect(Env.EnvConfig)(config)
      expect(yield* Schema.decodeEffect(Env.EnvConfig)(structuredClone(encoded))).toEqual(config)
    }))
})

interface Field {
  readonly path: string
  readonly name: string
  readonly description: unknown
  readonly optional: boolean
  readonly type: SchemaAST.AST
}

const fieldsOf = (ast: SchemaAST.AST, path: string): ReadonlyArray<Field> => {
  if (SchemaAST.isUnion(ast)) return ast.types.flatMap((member) => fieldsOf(member, path))

  if (SchemaAST.isArrays(ast)) return [...ast.elements, ...ast.rest].flatMap((item) => fieldsOf(item, `${path}[]`))

  if (!SchemaAST.isObjects(ast)) return []

  return [
    ...ast.propertySignatures.flatMap(({ name, type }) => {
      const encoded = SchemaAST.toEncoded(type)

      return [
        {
          path: `${path}.${String(name)}`,
          name: String(name),
          description: encoded.context?.annotations?.description,
          optional: SchemaAST.isOptional(encoded),
          type
        },
        ...fieldsOf(type, `${path}.${String(name)}`)
      ]
    }),
    ...ast.indexSignatures.flatMap(({ type }) => fieldsOf(type, `${path}.*`))
  ]
}

const literalsOf = (ast: SchemaAST.AST): ReadonlyArray<SchemaAST.LiteralValue> => {
  if (SchemaAST.isLiteral(ast)) return [ast.literal]

  if (SchemaAST.isUnion(ast)) return ast.types.flatMap(literalsOf)

  if (SchemaAST.isArrays(ast)) return [...ast.elements, ...ast.rest].flatMap(literalsOf)

  return []
}

const isArray = (node: Schema.Json): node is Schema.JsonArray => Array.isArray(node)

const objectOf = (node: Schema.Json | undefined): Schema.JsonObject | undefined =>
  node === undefined || node === null || isArray(node) || Predicate.isString(node) || Predicate.isNumber(node) ||
    Predicate.isBoolean(node) ?
    undefined :
    node

const propertiesOf = (node: Schema.Json): ReadonlyArray<readonly [string, Schema.Json]> => {
  if (isArray(node)) return node.flatMap(propertiesOf)

  const object = objectOf(node)

  if (object === undefined) return []

  return [...Object.entries(objectOf(object["properties"]) ?? {}), ...Object.values(object).flatMap(propertiesOf)]
}

const describes = (node: Schema.Json): boolean => {
  const object = objectOf(node)
  const allOf = object?.["allOf"]

  return Predicate.isString(object?.["description"]) ||
    (allOf !== undefined && isArray(allOf) && allOf.some(describes))
}

describe("Env.EnvConfig's documentation", () => {
  const fields = fieldsOf(Env.EnvConfig.ast, "")

  it("describes every field of the config", () => {
    expect(fields.length).toBeGreaterThan(0)
    expect(
      fields.filter(({ description }) => !Predicate.isString(description) || description === "").map(({ path }) => path)
    ).toEqual([])
  })

  it("describes every property of its JSON Schema, which the OpenAPI document holds", () => {
    const properties = propertiesOf(Schema.decodeUnknownSync(Schema.Json)(Schema.toJsonSchemaDocument(Env.EnvConfig)))

    expect(properties.length).toBeGreaterThan(0)
    expect(properties.filter(([, node]) => !describes(node)).map(([name]) => name)).toEqual([])
  })

  it("gives the default of every field a config may leave out, as decoding fills it in", () => {
    const misdescribed = fields.filter(({ optional }) => optional).flatMap(({ description, name, path, type }) => {
      const field = Schema.Struct({ [name]: Schema.make<Schema.Codec<unknown, unknown>>(type) })
      const filled = Schema.decodeUnknownSync(field)({})
      const encoded: unknown = Schema.encodeUnknownSync(field)(filled)[name]

      const whole = Predicate.isObject(encoded) && !Array.isArray(encoded) && Object.keys(encoded).length > 0
      const written = whole ? "{}" : Formatter.format(encoded)
      const same = !whole || Equal.equals(Schema.decodeUnknownSync(field)({ [name]: {} }), filled)

      return same && String(description).includes(`Default ${written}`) ? [] : [`${path}: Default ${written}`]
    })

    expect(misdescribed).toEqual([])
  })

  it("lists every value a field of a fixed set takes", () => {
    const unlisted = fields.flatMap(({ description, path, type }) =>
      literalsOf(SchemaAST.toEncoded(type)).flatMap((literal) =>
        String(description).includes(Formatter.format(literal)) ? [] : [`${path}: ${Formatter.format(literal)}`]
      )
    )

    expect(unlisted).toEqual([])
  })
})

describe("JudgeConfig", () => {
  const decodeJudge = Schema.decodeUnknownSync(JudgeConfig.JudgeConfig)

  const equivalenceJudgeConfig = {
    id: "equivalence",
    name: "equivalent",
    model: "openai/gpt-5.6-luna",
    base_url: "https://judge.test/api/v1",
    api_key_var: "DUMMY_API_KEY",
    sampling: { temperature: 0 },
    weight: 1
  }

  it("decodes a verifiers model_dump and keeps the plugin's own fields", () => {
    const judge = decodeJudge(referenceJudgeDump)
    expect(judge["answer_field"]).toBe("answer")
    expect(Schema.encodeSync(JudgeConfig.JudgeConfig)(judge)).toEqual(referenceJudgeDump)
  })

  it("keys a verdict by name, else by id", () => {
    expect(JudgeConfig.key(decodeJudge(equivalenceJudgeConfig))).toEqual(Option.some("equivalent"))
    expect(JudgeConfig.key(decodeJudge(referenceJudgeDump))).toEqual(Option.some("reference"))
    expect(JudgeConfig.key(decodeJudge({ model: "m" }))).toEqual(Option.none())
  })

  it("rejects a non-positive timeout and a non-finite weight", () => {
    expect(() => decodeJudge({ ...equivalenceJudgeConfig, timeout: { connect: 0 } })).toThrow()
    expect(() => decodeJudge({ ...equivalenceJudgeConfig, weight: Number.POSITIVE_INFINITY })).toThrow()
  })
})

describe("Sampling", () => {
  it("keeps provider-specific keys", () => {
    const fixture = { temperature: 0.2, max_tokens: 512, extra_body: { provider: { order: ["anthropic"] } } }
    const sampling = Schema.decodeSync(Sampling.Sampling)(fixture)
    expect(Schema.encodeSync(Sampling.Sampling)(sampling)).toEqual(fixture)
  })
})

describe("RewardFunctionConfig", () => {
  it("decodes verifiers' dump of an unset entry and our sparse form", () => {
    const decodeReward = Schema.decodeSync(RewardFunctionConfig.RewardFunctionConfig)
    expect(decodeReward({ fn: null, priority: null, weight: null })).toEqual({ fn: null, priority: null, weight: null })
    expect(decodeReward({ fn: "match" })).toEqual({ fn: "match" })
    expect(() => decodeReward({ fn: "match", weight: Number.NaN })).toThrow()
  })

  it.effect.prop(
    "round-trips through its encoding",
    [RewardFunctionConfig.RewardFunctionConfig],
    ([reward]) =>
      Effect.gen(function*() {
        const encoded = yield* Schema.encodeEffect(RewardFunctionConfig.RewardFunctionConfig)(reward)
        expect(yield* Schema.decodeEffect(RewardFunctionConfig.RewardFunctionConfig)(structuredClone(encoded)))
          .toEqual(reward)
      })
  )
})

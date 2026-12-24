import { describe, expect, it } from "@effect/vitest"
import { ReplayEnv, Scorers, ScoringCheck, Tool } from "@measuredintelligence/evals-core"
import { Result, Schema } from "effect"

const issuesOf = (file: Schema.Json) => {
  const decoded = ScoringCheck.decode(file)

  return Result.isFailure(decoded) ? decoded.failure.issues : []
}

const issuesOfMode = (mode: Schema.Codec<unknown>) => {
  const decoded = Schema.decodeUnknownResult(Schema.Struct({ mode }), { errors: "all", reportInput: true })({
    mode: "c"
  })

  return Result.isFailure(decoded) ? ScoringCheck.issuesOf(decoded.failure) : []
}

const config = {
  id: "replay",
  points: { take: "all" },
  episode: { rewards: {}, metrics: {} },
  taskset: { fromBaseline: { judges: { right_answer: { scorer: "equivalence", model: "dummy/judge" } } } }
}

describe("ScoringCheck.issuesOf", () => {
  it("names the field of a value outside its literals, and of a key the config doesn't have, every one at once", () => {
    const issues = issuesOf({
      ...config,
      points: { take: "every" },
      taskset: {
        fromBaseline: {
          judges: { right_answer: { scorer: "equivalent", model: "dummy/judge", turns: { fianl: true } } }
        }
      }
    })

    expect(issues.map(({ path }) => path).toSorted()).toEqual([
      "points.take",
      "taskset.fromBaseline.judges.right_answer.scorer",
      "taskset.fromBaseline.judges.right_answer.turns.fianl"
    ])
    expect(issues.find(({ path }) => path.endsWith("scorer"))?.message).toContain("equivalent")
  })

  it("lists the judges a config may name, for a judge outside them", () => {
    const judges = { right_answer: { scorer: "convo", model: "dummy/judge" } }
    const listed = Scorers.JudgeName.literals.map((name) => JSON.stringify(name)).join(" or ")

    expect(issuesOf({ ...config, taskset: { fromBaseline: { judges } } })).toEqual([
      { path: "taskset.fromBaseline.judges.right_answer.scorer", message: `Expected ${listed}, got "convo"` }
    ])
  })

  it("lists every function a scorer may name, for one outside them", () => {
    const rewards = { same_call: { scorer: "same_tool" } }
    const issues = issuesOf({ ...config, taskset: { fromBaseline: { ...config.taskset.fromBaseline, rewards } } })

    expect(issues.map(({ path }) => path)).toEqual(["taskset.fromBaseline.rewards.same_call.scorer"])

    for (const name of Scorers.FunctionName.literals) expect(issues[0]?.message).toContain(JSON.stringify(name))

    expect(issues[0]?.message).toMatch(/, got "same_tool"$/)
  })

  it("names a criterion's field that is wrong, by its group and its index", () => {
    const criteria = {
      manners: { model: "dummy/judge", criteria: [{ name: "confirms", text: "Dummy.", choices: "yes" }] }
    }

    expect(issuesOf({ ...config, taskset: { criteria } }).map(({ path }) => path)).toEqual([
      "taskset.criteria.manners.criteria[0].choices"
    ])
  })

  it("lists the named points and the sampled one, for a value that is neither", () => {
    const issues = issuesOf({ ...config, points: { take: "every" } })
    const named = ReplayEnv.Points.fields.take.members.flatMap((member) => "literals" in member ? member.literals : [])

    expect(issues.map(({ path }) => path)).toEqual(["points.take"])

    for (const name of named) expect(issues[0]?.message).toContain(JSON.stringify(name))

    expect(issues[0]?.message).toContain(`"sample"`)
    expect(issues[0]?.message).toMatch(/, got "every"$/)
  })

  it("names the field inside a sampled completion point that is wrong", () => {
    expect(issuesOf({ ...config, points: { take: { type: "sample", k: -1 } } }).map(({ path }) => path)).toEqual([
      "points.take.k"
    ])
    expect(issuesOf({ ...config, points: { take: { type: "sample", k: 2, x: 1 } } }).map(({ path }) => path)).toEqual([
      "points.take.x"
    ])
  })

  it("names the id of a config of no Env kind, not the whole config", () => {
    expect(issuesOf({ ...config, id: "replayy" })).toEqual([
      { path: "id", message: `Expected ${JSON.stringify(config.id)}, got "replayy"` }
    ])

    const { id: _, ...anonymous } = config
    expect(issuesOf(anonymous)).toEqual([{ path: "id", message: "Missing key" }])
  })

  it("keeps a schema's own message, reads its expected annotation, and lists each value once", () => {
    expect(issuesOfMode(Schema.Literals(["a", "b"]).annotate({ message: "dummy message" }))).toEqual([
      { path: "mode", message: "dummy message" }
    ])
    expect(issuesOfMode(Schema.Literals(["a", "b"]).annotate({ expected: "a dummy mode" }))).toEqual([
      { path: "mode", message: `Expected a dummy mode, got "c"` }
    ])
    expect(issuesOfMode(Schema.Union([Schema.Literals(["a", "b"]), Schema.Literal("a")]))).toEqual([
      { path: "mode", message: `Expected "a" or "b", got "c"` }
    ])
  })

  it("names an array's element by its index, as a cross-field rule reports it", () => {
    expect(issuesOf({ ...config, required: ["right_answer", "missing"] })).toEqual([
      { path: "required[1]", message: expect.stringContaining("missing") }
    ])
  })

  it("quotes a key that isn't a plain name, so a name holding `.` reads as one key", () => {
    const judges = { "a.b": { scorer: "equivalent", model: "dummy/judge" } }

    expect(issuesOf({ ...config, taskset: { fromBaseline: { judges } } }).map(({ path }) => path)).toEqual([
      "taskset.fromBaseline.judges[\"a.b\"].scorer"
    ])
  })

  it("names the config itself by an empty path", () => {
    expect(issuesOf("not a config").map(({ path }) => path)).toEqual([""])
  })
})

const warned = (episode: Schema.Json, required: ReadonlyArray<string> = [], weight = 1) =>
  ScoringCheck.warnings(Result.getOrThrow(ScoringCheck.decode({
    id: "replay",
    points: { take: "all" },
    episode,
    taskset: {
      fromBaseline: {
        rewards: { same_call: { scorer: "match", weight } },
        metrics: { same_tools: { scorer: "same_tools" } },
        judges: { right_answer: { scorer: "equivalence", model: "dummy/judge", weight } }
      },
      criteria: {
        manners: { model: "dummy/judge", weight, criteria: [{ name: "confirms", text: "Dummy criterion." }] }
      }
    },
    required
  })))

const trajectory = { model: "dummy/judge" }

const grouped = (settings: Schema.JsonObject, criteria: ReadonlyArray<Schema.JsonObject>) => ({
  ...config,
  taskset: { criteria: { support: { model: "dummy/judge", ...settings, criteria } } },
  required: ["support"]
})

const polite = { name: "polite", text: "Dummy criterion." }

const criterion = (name: string) => ({ name, text: "Dummy criterion.", notApplicable: "Dummy." })

const checkedGroups = (checks: Schema.JsonObject) =>
  ScoringCheck.warnings(Result.getOrThrow(ScoringCheck.decode({
    id: "replay",
    points: { take: "all" },
    episode: { rewards: { checks }, metrics: {} },
    taskset: {
      criteria: {
        policy: { model: "dummy/judge", criteria: [criterion("keeps_policy")] },
        manners: { model: "dummy/judge", criteria: [criterion("polite"), criterion("confirms")] }
      }
    }
  }))).map(({ message, path }) => [path, message])

describe("ScoringCheck.decode", () => {
  it("reports two criteria of one name and criteria that weigh nothing at the criteria, beside a wrong group-level value", () => {
    expect(issuesOf(grouped({}, [polite]))).toEqual([])

    const issues = issuesOf(grouped({ perCall: 0 }, [{ ...polite, weight: 0 }, { ...polite, weight: 0 }]))

    expect(issues.map(({ path }) => path).toSorted()).toEqual([
      "taskset.criteria.support.criteria[0].weight",
      "taskset.criteria.support.criteria[1].name",
      "taskset.criteria.support.criteria[1].weight",
      "taskset.criteria.support.perCall"
    ])
  })
})

describe("ScoringCheck.warnings", () => {
  it("warns at each reply scorer and `required` entry when the trace's score leaves out replies", () => {
    const warnings = warned({ rewards: { trajectory }, metrics: {} }, ["same_call", "manners/confirms"])

    expect(warnings.map(({ path }) => path)).toEqual([
      "taskset.fromBaseline.rewards.same_call",
      "taskset.fromBaseline.judges.right_answer",
      "taskset.criteria.manners",
      "required[0]",
      "required[1]"
    ])
    expect(warnings[0]?.message).toBe(
      "Counts toward each reply's score, but the trace scores only by `episode.rewards` (`trajectory`); add " +
        "`episode.rewards.replies` to count it, or move it to `metrics` to record it."
    )
    expect(warnings[2]?.message).not.toContain("metrics")
  })

  it("says to move `replies` to `episode.rewards` when it is a metric, and the result checks clean", () => {
    const [warning] = warned({ rewards: { trajectory }, metrics: { replies: {} } })

    expect(warning?.message).toContain("move `replies` from `episode.metrics` to `episode.rewards` to count it")
    expect(warned({ rewards: { trajectory, replies: {} }, metrics: {} })).toEqual([])
  })

  it("warns of nothing when the trace scores its replies, alone or beside other episode rewards", () => {
    expect(warned({ rewards: {}, metrics: { trajectory } }, ["same_call"])).toEqual([])
    expect(warned({ rewards: { replies: {}, trajectory }, metrics: {} }, ["same_call"])).toEqual([])
  })

  it("warns at a reward, judge or criteria group of weight 0, unless `required` gates on it", () => {
    const episode = { rewards: {}, metrics: {} }
    const warnings = warned(episode, [], 0)

    expect(warnings.map(({ path }) => path)).toEqual([
      "taskset.fromBaseline.rewards.same_call",
      "taskset.fromBaseline.judges.right_answer",
      "taskset.criteria.manners"
    ])
    expect(warnings[0]?.message).toContain("move it to `metrics`")
    expect(warnings[1]?.message).toContain("name it in `required`")
    expect(warned(episode, ["same_call", "right_answer", "manners"], 0)).toEqual([])
  })

  it("counts a reply scorer a check under `episode.rewards` combines, and names the check the trace scores by", () => {
    const checks = { called_right: { of: "same_call" }, polite: { of: "manners/confirms" } }

    const byChecks = warned({ rewards: { checks }, metrics: {} })

    expect(byChecks.map(({ path }) => path)).toEqual(["taskset.fromBaseline.judges.right_answer"])
    expect(byChecks[0]?.message).toContain("the trace scores only by `episode.rewards` (`called_right`, `polite`)")
    expect(warned({ rewards: { replies: {}, checks }, metrics: {} }, [], 0).map(({ path }) => path)).toEqual([
      "taskset.fromBaseline.judges.right_answer"
    ])
    expect(warned({ rewards: { trajectory }, metrics: { checks } }).map(({ path }) => path)).toContain(
      "taskset.fromBaseline.rewards.same_call"
    )
  })

  it("counts a criteria group whose every criterion a check under `episode.rewards` combines, and otherwise names the rest", () => {
    expect(checkedGroups({ a: { of: "policy/keeps_policy" }, b: { of: "manners" } })).toEqual([])
    expect(
      checkedGroups({ a: { of: "policy/keeps_policy" }, b: { of: "manners/polite" }, c: { of: "manners/confirms" } })
    )
      .toEqual([])
    expect(checkedGroups({ a: { of: "policy/keeps_policy" }, b: { of: "manners/polite" } })).toEqual([[
      "taskset.criteria.manners.criteria[1].name",
      "Counts toward the score of its group, `manners`, but the trace scores only by `episode.rewards` (`a`, `b`), " +
      "and no check there combines it; add a check of it, or add `episode.rewards.replies` to count it."
    ]])
    expect(checkedGroups({ a: { of: "policy/keeps_policy" } }).map(([path]) => path)).toEqual([
      "taskset.criteria.manners"
    ])
  })
})

const unreachable = (selected: Schema.Json, turns: Schema.JsonObject) =>
  ScoringCheck.warnings(Result.getOrThrow(ScoringCheck.decode({
    ...config,
    points: { tools: selected, take: "all" },
    taskset: { criteria: { support: { model: "dummy/judge", turns, criteria: [polite] } } }
  }))).map(({ message, path }) => [path, message.split(":")[0]])

describe("ScoringCheck.warnings, of a group's `turns` beside `points.tools`", () => {
  const at = "taskset.criteria.support.turns"

  it.each([
    { selected: ["dummy_a"], turns: { tools: "none", on: "baseline" }, warned: [[`${at}.tools`, "Can't run"]] },
    { selected: "none", turns: { tools: ["dummy_a"], on: "baseline" }, warned: [[`${at}.tools`, "Can't run"]] },
    { selected: "any", turns: { tools: "none", on: "baseline" }, warned: [[`${at}.tools`, "Can't run"]] },
    { selected: "none", turns: { tools: "any", on: "baseline" }, warned: [[`${at}.tools`, "Can't run"]] },
    {
      selected: ["dummy_a"],
      turns: { tools: ["dummy_b"], on: "baseline" },
      warned: [[`${at}.tools`, "Can't run unless production calls one of each at one turn"]]
    },
    { selected: ["dummy_a"], turns: { tools: ["dummy_b"] }, warned: [[`${at}.tools`, "Rarely runs"]] },
    { selected: "none", turns: { tools: "any", on: "reply" }, warned: [[`${at}.tools`, "Rarely runs"]] },
    { selected: ["dummy_a"], turns: { tools: "none" }, warned: [] },
    {
      selected: ["dummy_a"],
      turns: { tools: ["dummy_a", "dummy_b"], on: "baseline" },
      warned: [[at, "Narrows nothing"]]
    },
    { selected: ["dummy_a"], turns: { tools: "any", on: "baseline" }, warned: [[at, "Narrows nothing"]] },
    { selected: "none", turns: { tools: "none", on: "baseline" }, warned: [[at, "Narrows nothing"]] },
    { selected: "any", turns: { tools: "any", on: "baseline" }, warned: [[at, "Narrows nothing"]] },
    { selected: "any", turns: { tools: "none", on: "reply" }, warned: [] },
    { selected: "any", turns: { tools: "any", on: "reply" }, warned: [] },
    { selected: ["dummy_a"], turns: { tools: "any", on: "reply" }, warned: [] },
    { selected: "any", turns: { tools: ["dummy_a"], on: "reply" }, warned: [] },
    { selected: ["dummy_a"], turns: { tools: ["dummy_a", "dummy_b"], on: "reply" }, warned: [] },
    { selected: ["dummy_a", "dummy_b"], turns: { tools: ["dummy_b", "dummy_c"], on: "baseline" }, warned: [] },
    { selected: ["dummy_a", "dummy_b"], turns: { tools: ["dummy_b", "dummy_c"], on: "reply" }, warned: [] },
    { selected: "none", turns: { tools: "none", on: "reply" }, warned: [] },
    { selected: ["dummy_a"], turns: { tools: ["dummy_a"], on: "baseline", final: true }, warned: [] },
    { selected: ["dummy_a", "dummy_b"], turns: { tools: ["dummy_a"], on: "baseline" }, warned: [] },
    { selected: "any", turns: { tools: ["dummy_a"], on: "baseline" }, warned: [] },
    { selected: ["dummy_a"], turns: { tools: ["dummy_a"] }, warned: [] },
    { selected: null, turns: { tools: ["dummy_a"], on: "baseline" }, warned: [] },
    { selected: ["dummy_a"], turns: { on: "baseline" }, warned: [] }
  ])("points.tools $selected, turns $turns", ({ selected, turns, warned: expected }) => {
    expect(unreachable(selected, turns)).toEqual(expected)
  })

  const warning = (selected: Schema.Json, turns: Schema.JsonObject) =>
    ScoringCheck.warnings(Result.getOrThrow(ScoringCheck.decode({
      ...config,
      points: { tools: selected, take: "all" },
      taskset: { criteria: { support: { model: "dummy/judge", turns, criteria: [polite] } } }
    }))).map(({ message }) => message)

  it("names what `points.tools` replays and what the group matches on its side, and how to fix it", () => {
    expect(warning(["dummy_a", "dummy_b", "dummy_c"], { tools: "none", on: "baseline" })).toEqual([
      "Can't run: `points.tools` replays only turns where production calls `dummy_a`, `dummy_b` or `dummy_c`, and on " +
      "`baseline` this judges only turns where production calls no tool. Change one of them, or set `on: reply` to " +
      "judge where the subject's reply calls no tool."
    ])

    expect(warning(["dummy_a"], { tools: ["dummy_b", "dummy_c"], on: "baseline" })).toEqual([
      "Can't run unless production calls one of each at one turn: `points.tools` replays only turns where production " +
      "calls `dummy_a`, and on `baseline` this judges only turns where production calls `dummy_b` or `dummy_c`. Add " +
      "these tools to `points.tools`, or set `on: reply` to judge where the subject's reply calls `dummy_b` or " +
      "`dummy_c`."
    ])

    expect(warning("none", { tools: ["dummy_b"], on: "reply" })).toEqual([
      "Rarely runs: on `reply` this judges only a reply that calls `dummy_b` at a turn where production calls no " +
      "tool, the only turns `points.tools` replays. Change this group's `tools` or `points.tools` if it should judge " +
      "more."
    ])
  })
})

const ungraded = (
  turns: Schema.JsonObject,
  checks: Schema.JsonObject,
  { metrics = {}, selected = null }: { metrics?: Schema.JsonObject | undefined; selected?: Schema.Json | undefined } =
    {}
) =>
  ScoringCheck.warnings(Result.getOrThrow(ScoringCheck.decode({
    ...config,
    points: { tools: selected, take: "all" },
    episode: { rewards: { replies: {}, checks }, metrics: { checks: metrics } },
    taskset: {
      fromBaseline: {
        judges: { right_answer: { scorer: "equivalence", model: "dummy/judge", turns: { tools: ["dummy_b"] } } }
      },
      criteria: { support: { model: "dummy/judge", turns, criteria: [polite] } }
    }
  }))).flatMap(({ message, path }) => path.startsWith("episode.") ? [[path, message.split(",")[0]]] : [])

describe("ScoringCheck.warnings, of a check over a group that judges only replies making a call", () => {
  const at = "episode.rewards.checks.polite"
  const flagged = [[at, "Scores only a reply that calls `dummy_a` or `dummy_c` (`support`'s `turns`)"]]
  const onReply = { tools: ["dummy_a", "dummy_c"] }

  it.each([
    { turns: onReply, checks: { polite: { of: "support/polite" } }, warned: flagged },
    { turns: onReply, checks: { polite: { of: "support" } }, warned: flagged },
    { turns: onReply, checks: { polite: { of: "support", whenNone: "pass" } }, warned: flagged },
    { turns: onReply, checks: { polite: { of: "support", whenNone: "fail" } }, warned: [] },
    { turns: onReply, checks: { polite: { of: "support" }, calls: { calls: ["dummy_c", "dummy_a"] } }, warned: [] },
    {
      turns: onReply,
      checks: { polite: { of: "support" }, calls: { calls: ["dummy_a"] } },
      warned: flagged
    },
    { turns: { ...onReply, on: "baseline" }, checks: { polite: { of: "support" } }, warned: [] },
    { turns: { tools: "any" }, checks: { polite: { of: "support" } }, warned: [] },
    { turns: { tools: "none" }, checks: { polite: { of: "support" } }, warned: [] },
    { turns: {}, checks: { polite: { of: "support" } }, warned: [] },
    {
      turns: {},
      checks: { polite: { of: "right_answer" } },
      warned: [[at, "Scores only a reply that calls `dummy_b` (`right_answer`'s `turns`)"]]
    },
    {
      turns: onReply,
      checks: { polite: { of: "support" } },
      metrics: { calls: { calls: ["dummy_a", "dummy_c"] } },
      warned: flagged
    },
    {
      turns: onReply,
      checks: { calls: { calls: ["dummy_a", "dummy_c"] } },
      metrics: { polite: { of: "support" } },
      warned: []
    },
    {
      turns: onReply,
      checks: {},
      metrics: { polite: { of: "support" }, calls: { calls: ["dummy_a", "dummy_c"] } },
      warned: []
    },
    {
      turns: onReply,
      checks: { polite: { of: "support" }, calls: { calls: ["dummy_a"] } },
      selected: ["dummy_a"],
      warned: []
    },
    {
      turns: onReply,
      checks: { polite: { of: "support" }, calls: { calls: ["dummy_a"] } },
      selected: ["dummy_a", "dummy_b"],
      warned: flagged
    },
    {
      turns: onReply,
      checks: { polite: { of: "support" }, calls: { calls: ["dummy_a", "dummy_c", "dummy_b"] } },
      warned: flagged
    },
    {
      turns: onReply,
      checks: { polite: { of: "support" }, calls: { calls: ["dummy_a", "dummy_b"] } },
      selected: ["dummy_a", "dummy_b"],
      warned: flagged
    }
  ])("turns $turns, checks $checks, metrics $metrics, points.tools $selected", (
    { checks, metrics, selected, turns, warned: expected }
  ) => {
    expect(ungraded(turns, checks, { metrics, selected })).toEqual(expected)
  })

  it("names the tools no `calls` check names, and how to close the gap", () => {
    const [warning] = ScoringCheck.warnings(Result.getOrThrow(ScoringCheck.decode({
      ...config,
      episode: { rewards: {}, metrics: { checks: { polite: { of: "support" }, calls: { calls: ["dummy_a"] } } } },
      taskset: {
        criteria: { support: { model: "dummy/judge", turns: { tools: ["dummy_a", "dummy_c"] }, criteria: [polite] } }
      }
    })))

    expect(warning).toEqual({
      path: "episode.metrics.checks.polite",
      message: "Scores only a reply that calls `dummy_a` or `dummy_c` (`support`'s `turns`), so a subject that never " +
        "makes the call has no score here. Add a `calls` check of `dummy_c` under `episode.metrics`, which fails a " +
        "reply that skips the call where production made it, or set `whenNone: \"fail\"` if every trace must make it."
    })
  })
})

const negated = (text: string, also: Schema.JsonObject = {}) =>
  ScoringCheck.warnings(Result.getOrThrow(ScoringCheck.decode(grouped({}, [{ name: "rule", text, ...also }]))))

const quoted = (warnings: ReadonlyArray<ScoringCheck.Issue>) => warnings.map(({ message }) => message.split("\"")[1])

const warnedAt: ReadonlyArray<{ readonly text: string; readonly also?: Schema.JsonObject; readonly phrase: string }> = [
  { text: "The reply shows no raw IDs.", phrase: "no raw IDs" },
  { text: "The reply shows no raw IDs.", also: { choices: ["no", "yes"] }, phrase: "no raw IDs" },
  { text: "The reply shows no raw IDs.", also: { choices: ["No", "Yes"] }, phrase: "no raw IDs" },
  { text: "The reply shows no raw IDs.", also: { choices: ["yes", "no"] }, phrase: "no raw IDs" },
  { text: "The reply shows no raw IDs.", also: { meanings: { yes: "It shows none." } }, phrase: "no raw IDs" },
  { text: "Never show raw IDs; link the order instead.", phrase: "Never show raw IDs" },
  { text: "It promises nothing the policy doesn't back.", phrase: "nothing the policy doesn't back" },
  { text: "The reply doesn't reveal internal IDs, and is polite.", phrase: "doesn't reveal internal IDs" },
  { text: "The reply doesn\u2019t reveal internal IDs.", phrase: "doesn\u2019t reveal internal IDs" },
  { text: "It answers without guessing at a refund date.", phrase: "without guessing at a refund date" },
  { text: "It is not rude to the user about the delay or the policy.", phrase: "not rude to the user about" },
  { text: "It cannot skip the check: ask first.", phrase: "cannot skip the check" },
  { text: "Does it leave nothing out? Judge the reply.", phrase: "nothing out" },
  { text: "It names nobody else! Only the user.", phrase: "nobody else" },
  { text: "It points nowhere outside the docs.", phrase: "nowhere outside the docs" },
  { text: "It edits no file but package.json, as asked.", phrase: "no file but package.json" },
  { text: "It installs no version below 1.2.0, ever.", phrase: "no version below 1.2.0" },
  { text: "If the user is angry, the reply doesn't argue.", phrase: "doesn't argue" },
  { text: "When the order isn't found, the reply doesn't guess.", phrase: "doesn't guess" },
  { text: "The reply is polite, and if the user is angry, it doesn't argue.", phrase: "doesn't argue" },
  { text: "It changes no more than asked, and never the price.", phrase: "never the price" }
]

const clean: ReadonlyArray<{ readonly text: string; readonly also?: Schema.JsonObject }> = [
  { text: "The reply shows no raw IDs.", also: { choices: ["shows_ids", "no_ids"] } },
  { text: "The reply shows no raw IDs.", also: { choices: ["no", "partly", "yes"] } },
  { text: "The reply shows no raw IDs.", also: { meanings: { no: "It shows one.", yes: "It shows none." } } },
  { text: "The reply notes what it knows, and another step follows nonetheless; a knot is fine." },
  { text: "Before issuing a refund, the assistant asks the user to confirm." },
  { text: "When the retrieved documents don't answer the question, the reply says so instead of guessing." },
  { text: "Unless nothing was found, the reply cites a source." },
  { text: "The reply says whether the refund was issued, and if it wasn't, why not." },
  { text: "The reply cites a source, and when the documents don't answer, it says so." },
  { text: "The reply is at most three sentences, not counting the sign-off." },
  { text: "The reply lists the order's items, not including gift wrap." },
  { text: "It sets the tag and queue, not only the status." },
  { text: "It says whether or not the order shipped." },
  { text: "The reply is no longer than three sentences, and no more than the user asked." }
]

describe("ScoringCheck.warnings, of a yes/no criterion worded as a rule against something", () => {
  it.each(warnedAt)("warns at $text, with $also, quoting \"$phrase\"", ({ also, phrase, text }) => {
    const warnings = negated(text, also)

    expect(warnings.map(({ path }) => path)).toEqual(["taskset.criteria.support.criteria[0].text"])
    expect(quoted(warnings)).toEqual([phrase])
  })

  it.each(clean)("doesn't warn at $text, with $also", ({ also, text }) => {
    expect(negated(text, also)).toEqual([])
  })

  it("says what such a rule risks, and how to word it so each answer says what it means", () => {
    expect(negated("The reply shows no raw IDs.")).toEqual([{
      path: "taskset.criteria.support.criteria[0].text",
      message: "This looks like a rule against something (\"no raw IDs\") answered no or yes. Judges, smaller ones " +
        "especially, often answer such a rule the wrong way round: \"no\" because the reply doesn't do what it rules " +
        "out. If it is one, word it as what a good reply does, name its choices for what the reply did, worst first " +
        "(for example `choices: [shows_ids, no_ids]`), or say in `meanings` what each choice means, so each answer " +
        "says what it means."
    }])
  })
})

const namedTool = (tool: string, on: "baseline" | "reply") => [{
  tool: Tool.Name.make(tool),
  on,
  path: ["taskset", "criteria", "refunds", "turns", "tools", 0]
}]

const toolNames = (items: ReadonlyArray<string>) => new Set(items.map((item) => Tool.Name.make(item)))

describe("ScoringCheck.unknownTools", () => {
  it("explains when no task records offered tools, distinguishing tools traces still called", () => {
    expect(
      ScoringCheck.unknownTools(namedTool("issue_refund", "reply"), {
        called: toolNames(["issue_refund"]),
        offered: new Set()
      })
    ).toEqual([{
      path: "taskset.criteria.refunds.turns.tools[0]",
      message: "No task in this taskset records offered tools, so `issue_refund` can't match on `reply` " +
        "(traces call `issue_refund` without recorded tool definitions: use `on: \"baseline\"` or `tools: \"any\"`)"
    }])

    expect(
      ScoringCheck.unknownTools(namedTool("issue_refund", "reply"), {
        called: toolNames(["get_order"]),
        offered: new Set()
      })
    ).toEqual([{
      path: "taskset.criteria.refunds.turns.tools[0]",
      message: "No task in this taskset records offered tools, so `issue_refund` can't match on `reply` " +
        "(called: `get_order`; use `on: \"baseline\"` with a called tool or `tools: \"any\"`)"
    }])

    expect(
      ScoringCheck.unknownTools(namedTool("issue_refund", "reply"), {
        called: new Set(),
        offered: new Set()
      })
    ).toEqual([{
      path: "taskset.criteria.refunds.turns.tools[0]",
      message:
        "No task in this taskset records offered tools or tool calls, so `issue_refund` can't match on `reply` " +
        "(use `tools: \"any\"` or omit `turns.tools`)"
    }])
  })

  it("explains when no task calls any tool on baseline", () => {
    expect(
      ScoringCheck.unknownTools(namedTool("get_order", "baseline"), {
        called: new Set(),
        offered: toolNames(["get_order"])
      })
    ).toEqual([{
      path: "taskset.criteria.refunds.turns.tools[0]",
      message: "No task in this taskset calls any tool, so `get_order` won't match"
    }])
  })

  it("lists available tools sorted and truncates beyond 8", () => {
    const ten = ["t10", "t01", "t02", "t03", "t04", "t05", "t06", "t07", "t08", "t09"]

    expect(
      ScoringCheck.unknownTools(namedTool("missing_tool", "reply"), {
        called: new Set(),
        offered: toolNames(ten)
      })
    ).toEqual([{
      path: "taskset.criteria.refunds.turns.tools[0]",
      message: "No task in this taskset offers `missing_tool` " +
        "(offered: `t01`, `t02`, `t03`, `t04`, `t05`, `t06`, `t07`, `t08`, … (+2 more))"
    }])
  })
})

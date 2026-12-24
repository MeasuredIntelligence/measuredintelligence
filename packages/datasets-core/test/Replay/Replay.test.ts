import { describe, expect, it } from "@effect/vitest"
import { Replay } from "@measuredintelligence/datasets-core"
import { Ids, ReplayEnv, ReplayTask, Score, Settings, Trace } from "@measuredintelligence/evals-core"
import { ReplayTasks } from "@measuredintelligence/evals-core/testing"
import { Option, Predicate, Schema, Struct } from "effect"

const config = Schema.decodeSync(ReplayEnv.Config)({
  id: "replay",
  points: { take: "all" },
  episode: { rewards: {}, metrics: {} },
  taskset: {
    criteria: {
      manners: {
        model: "dummy/judge",
        criteria: [{ name: "polite", text: "Is the answer polite?", choices: ["no", "yes"] }]
      }
    }
  }
})

const points = ReplayEnv.points(
  config,
  ReplayTasks.dataOf({
    system: "Handle orders.",
    workload: "wl_orders",
    tools: [],
    messages: ["refund", "balance", "receipt", "delivery"].flatMap((subject) => [
      { role: "user", content: subject },
      { role: "assistant", content: `Original answer about ${subject}.` }
    ])
  })
)

describe("Replay.selectReply", () => {
  const attempt: ReplayEnv.Attempt = {
    trace: Ids.TraceId.make("saved-answer"),
    point: points[1]!,
    scores: { rewards: {}, metrics: {} }
  }

  const system = "Refund only the unpaid balance."
  const request = { role: "user", content: "Refund my order." }

  const lookup = {
    role: "assistant",
    tool_calls: [{ id: "lookup", name: "order", arguments: "{}" }],
    reasoning_content: "Check earlier credits."
  }

  const credit = { role: "tool", tool_call_id: "lookup", content: "Paid $80. Credited $30." }

  const reply = {
    role: "assistant",
    tool_calls: [{ id: "refund", name: "refund", arguments: "{\"amount\":50}" }],
    reasoning_content: "The balance is $50."
  }

  const tools = [{ name: "order" }, { name: "refund", parameters: { type: "object" } }]

  const trace = Schema.decodeUnknownSync(Trace.Trace)({
    id: attempt.trace,
    task: { type: "ReplayTask", data: { answer: "The baseline's reply." } },
    agent: { config: {} },
    tools,
    nodes: [
      { message: { role: "system", content: system }, tools },
      { parent: 0, message: request },
      { parent: 1, message: { ...lookup, provider_state: [{ signature: "history" }] } },
      { parent: 2, message: credit },
      { parent: 3, message: { ...reply, provider_state: [{ encrypted_content: "target" }] }, sampled: true }
    ],
    calls: [{ node: 4 }]
  })

  const selection = { point: 3, system_prompt: system, messages: [request, lookup, credit], tools, reply }

  it("selects only the sampled reply with the actual prompt, tools and visible reasoning from the saved attempt", () => {
    expect(Replay.selectReply(trace, attempt)).toStrictEqual(Option.some(selection))
  })

  it("keeps the saved reply and dropped settings when the trial fails, distinguishing a refusal", () => {
    const seed = ReplayTask.NotSent.cases.Unreadable.make({ key: Settings.SamplingKey.make("seed") })
    const failed = { errors: [{ type: "ProduceError", message: "dummy" }] } satisfies Pick<ReplayEnv.Outcome, "errors">

    expect(Replay.answer(trace, { ...attempt, notSent: [seed] }, failed)).toEqual(
      Option.some({ selection, trialFailed: true, notSent: [seed] })
    )
    expect(Replay.answer(trace, attempt, { ...failed, refused: [points[2]!.index] })).toEqual(
      Option.some({ selection, trialFailed: false })
    )
  })

  it("keeps a multipart opening replaced in place at its original message index", () => {
    const replaced = {
      ...attempt,
      point: { ...attempt.point, index: ReplayTask.MessageIndex.make(4) },
      placement: Schema.decodeSync(ReplayTask.Placement)({ placed: "replaced", laterSystemKept: 0, partsDropped: 1 })
    }

    expect(Replay.selectReply(trace, replaced)).toStrictEqual(Option.some({
      point: 4,
      messages: [{ role: "system", content: system }, request, lookup, credit],
      tools,
      reply
    }))
  })

  const nodes = trace.nodes!
  const root = nodes[0]!
  const target = nodes[4]!
  const call = trace.calls![0]!

  it.each([
    ["a different attempt", { id: Ids.TraceId.make("different-attempt") }],
    ["no calls", { calls: [] }],
    ["multiple calls for the same reply", { calls: [call, call] }],
    ["a call for an earlier reply", { calls: [{ node: Ids.NodeId.make(2) }] }],
    ["no nodes", { nodes: [] }],
    ["a missing reply", { nodes: nodes.slice(0, -1) }],
    ["a root with a parent", { nodes: nodes.with(0, { ...root, parent: Ids.NodeId.make(0) }) }],
    ["a gap in the prompt", { nodes: nodes.with(2, { ...nodes[2]!, parent: null }) }],
    ["a reply on another branch", { nodes: nodes.with(4, { ...target, parent: Ids.NodeId.make(1) }) }],
    ["an unsampled reply", { nodes: nodes.with(4, { ...target, sampled: false }) }],
    ["a sampled tool message", { nodes: nodes.with(4, { ...target, message: nodes[3]!.message }) }]
  ])("rejects %s", (_, change) => {
    expect(Replay.selectReply({ ...trace, ...change }, attempt)).toEqual(Option.none())
  })

  it("accepts an explicit null parent at the root", () => {
    const recorded = { ...trace, nodes: nodes.with(0, { ...root, parent: null }) }

    expect(Replay.selectReply(recorded, attempt)).toStrictEqual(Option.some(selection))
  })

  it("requires the prompt to end at the attempted point", () => {
    expect(Replay.selectReply(trace, { ...attempt, point: points[0]! })).toEqual(Option.none())
  })

  it("prefers the root tools and distinguishes an empty tool list from missing tools", () => {
    const inherited = { ...trace, nodes: nodes.with(0, Struct.omit(root, ["tools"])) }

    expect(Replay.selectReply({ ...trace, tools: [] }, attempt)).toStrictEqual(Option.some(selection))
    expect(Replay.selectReply({ ...inherited, tools: [] }, attempt)).toStrictEqual(
      Option.some({ ...selection, tools: [] })
    )
    expect(Replay.selectReply(Struct.omit(inherited, ["tools"]), attempt)).toEqual(Option.none())
  })
})

describe("Replay.compare", () => {
  const name = Ids.ScorerName.make("manners/polite")
  const subject = ReplayEnv.Replier.cases.candidate.make({ model: Ids.ModelId.make("dummy/teacher") })
  const minimum = Score.Score.make(1)

  const answered = (...results: ReadonlyArray<number | "filtered" | "inapplicable">) =>
    results.map((result, i) => ({
      point: points[i]!,
      trace: Ids.TraceId.make(`saved-${i}`),
      scores: { rewards: {}, metrics: { [name]: Predicate.isNumber(result) ? result : null } },
      skipped: result === "filtered" ? [Ids.ScorerName.make("manners")] : []
    }))

  const grade = (attempts: ReplayEnv.Outcome["attempts"]) => Replay.grades(config, subject, { attempts }, name)

  it("compares a reply check at matching points and separates incomplete evidence", () => {
    const attempts = answered(1, 1, "inapplicable", "filtered")
    const other = answered(0, 1).toReversed()
    const matches = Replay.compare(points, grade(attempts), Option.some(grade(other)), minimum)

    expect(matches.map(({ source, comparison }) => [source, Option.getOrThrow(comparison)])).toEqual([
      ["scored", "scored"],
      ["scored", "scored"],
      ["inapplicable", "missing"],
      ["skipped", "missing"]
    ])
    expect(matches.flatMap(({ selected }) => Option.toArray(selected))).toEqual([
      { source: attempts[0], comparison: Option.some(other[1]!) }
    ])
    expect(Replay.coverage(matches.slice(1))).toEqual({
      source: { scored: 1, skipped: 1, missing: 0, refused: 0, failed: 0, unknown: 0, inapplicable: 1 },
      comparison: Option.some({ scored: 1, skipped: 0, missing: 2, refused: 0, failed: 0, unknown: 0, inapplicable: 0 })
    })
  })

  it("requires the source to pass and the comparison to have a failing score", () => {
    const attempts = answered(0, 1, 1, 1)
    const other = answered(0, 0, "filtered")
    const matches = Replay.compare(points, grade(attempts), Option.some(grade(other)), minimum)

    expect(matches.flatMap(({ selected }) => Option.toArray(selected))).toEqual([
      { source: attempts[1], comparison: Option.some(other[1]!) }
    ])
  })

  it("carries both coverage counts across slices without mutating the previous counts", () => {
    const source = grade(answered(1, 1, "filtered"))
    const other = grade(answered(0, "inapplicable"))
    const matches = Replay.compare(points, source, Option.some(other), minimum)
    const start = Replay.coverage([], Replay.emptyCoverage(true))
    const first = Replay.coverage(matches.slice(0, 2), start)
    const total = Replay.coverage(matches.slice(2), first)

    expect(start.comparison).toEqual(Option.some({
      scored: 0,
      skipped: 0,
      missing: 0,
      refused: 0,
      failed: 0,
      unknown: 0,
      inapplicable: 0
    }))
    expect(first.source.missing).toBe(0)
    expect(Option.getOrThrow(first.comparison).missing).toBe(0)
    expect(total).toEqual({
      source: { scored: 2, skipped: 1, missing: 1, refused: 0, failed: 0, unknown: 0, inapplicable: 0 },
      comparison: Option.some({ scored: 1, skipped: 0, missing: 2, refused: 0, failed: 0, unknown: 0, inapplicable: 1 })
    })
  })

  it("does not borrow a score from a different history at the same message index", () => {
    const [first] = answered(1)
    const different = { ...first!, point: { ...first!.point, key: points[1]!.key } }

    const matches = Replay.compare(points.slice(0, 1), grade([different]), Option.none(), minimum)

    expect(matches).toEqual([{ point: 1, source: "unknown", comparison: Option.none(), selected: Option.none() }])
  })

  it("keeps an explicitly missing production reply separate from a judge failure at another point", () => {
    const production = ReplayEnv.Replier.cases.production.make({})

    const outcome: ReplayEnv.Outcome = {
      attempts: [],
      firstDivergence: null,
      scores: {},
      unreplied: [points[0]!.index],
      errors: [{ type: "VerifierError", message: "judge failed" }]
    }

    const grades = Replay.grades(config, production, outcome, name)
    const matches = Replay.compare(points.slice(0, 2), grades, Option.none(), minimum)
    expect(matches.map(({ source }) => source)).toEqual(["missing", "failed"])
    expect(Replay.coverage(matches).source).toMatchObject({ missing: 1, failed: 1 })
  })

  it("distinguishes refusals from failed points and counts just the source without a comparison", () => {
    const attempts = answered(1)

    const failed = Replay.grades(config, subject, {
      attempts,
      refused: [points[1]!.index],
      errors: [{ type: "ProduceError", message: "dummy" }]
    }, name)

    const matches = Replay.compare(points, failed, Option.none(), minimum)
    expect(matches.map(({ source }) => source)).toEqual(["scored", "refused", "failed", "failed"])
    expect(matches.flatMap(({ selected }) => Option.toArray(selected))).toEqual([
      { source: attempts[0], comparison: Option.none() }
    ])
    expect(Replay.coverage(matches)).toEqual({
      source: { scored: 1, skipped: 0, missing: 0, refused: 1, failed: 2, unknown: 0, inapplicable: 0 },
      comparison: Option.none()
    })
  })

  it("leaves absent scores unknown when older attempts did not record skipped judges", () => {
    const old = answered(1, 1, "inapplicable", "filtered").map(({ point, trace, scores }) => ({ point, trace, scores }))
    const matches = Replay.compare(points, grade(old), Option.none(), minimum)
    expect(matches.map(({ source }) => source)).toEqual(["scored", "scored", "unknown", "unknown"])
    expect(Replay.coverage(matches).source.unknown).toBe(2)
  })
})

import {
  type Graph,
  type Ids,
  ReplayEnv,
  type ReplayTask,
  type Score,
  type Trace,
  Wire
} from "@measuredintelligence/evals-core"
import { Array as Arr, Option, Predicate, Record } from "effect"
import { visible, visibleAssistant } from "../Example/Example.ts"
import { type Answer, Coverage, type Selection } from "./Selection.ts"

export * from "./Selection.ts"

const isLinear = (nodes: ReadonlyArray<Graph.Linked>) =>
  nodes.every(({ parent }, index) => index === 0 ? Predicate.isNullish(parent) : parent === index - 1)

const sampledTurn = ({ nodes = [], calls = [] }: Trace.Trace) => {
  if (!Predicate.isTupleOf(calls, 1) || calls[0].node !== nodes.length - 1) return Option.none()

  if (!Arr.isReadonlyArrayNonEmpty(nodes) || !isLinear(nodes)) return Option.none()

  const [prompt, { sampled, message }] = Arr.unappend(nodes)

  if (!sampled || message.role !== "assistant") return Option.none()

  return Option.some({ root: nodes[0], prompt, reply: message })
}

export const selectReply = (trace: Trace.Trace, attempt: ReplayEnv.Attempt): Option.Option<Selection> =>
  Option.gen(function*() {
    if (trace.id !== attempt.trace) return yield* Option.none()

    const { root, prompt, reply } = yield* sampledTurn(trace)
    const tools = yield* Option.orElse(Option.fromUndefinedOr(root.tools), () => Option.fromUndefinedOr(trace.tools))

    const index = attempt.point.index

    const replacedInPlace = prompt.length === index &&
      Option.exists(Option.fromUndefinedOr(attempt.placement), ({ placed }) => placed === "replaced")

    const system = !replacedInPlace && root.message.role === "system" && Predicate.isString(root.message.content)
      ? Option.some(root.message.content)
      : Option.none()

    const messages = Option.isSome(system) ? prompt.slice(1) : prompt

    if (messages.length !== index) return yield* Option.none()

    return Wire.compact<Selection>({
      point: index,
      system_prompt: Option.getOrUndefined(system),
      messages: messages.map(({ message }) => visible(message)),
      tools,
      reply: visibleAssistant(reply)
    })
  })

export const answer = (
  trace: Trace.Trace,
  attempt: ReplayEnv.Attempt,
  outcome: Pick<ReplayEnv.Outcome, "errors" | "refused">
): Option.Option<Answer> =>
  Option.map(
    selectReply(trace, attempt),
    (selection) => Wire.compact<Answer>({ selection, notSent: attempt.notSent, trialFailed: ReplayEnv.fails(outcome) })
  )

type Unscored = Exclude<keyof Coverage, "scored">

type Grade = Unscored | { readonly score: number; readonly attempt: ReplayEnv.Attempt }

export const grades = (
  config: ReplayEnv.Config,
  subject: { readonly _tag: ReplayEnv.SubjectKind },
  outcome: Pick<ReplayEnv.Outcome, "attempts" | "refused" | "unreplied" | "errors">,
  check: Ids.ScorerName
) => {
  const scorer = Arr.findFirst(ReplayEnv.subjectScorers(config, subject), ({ name }) => name === check)
  const byIndex = new Map(outcome.attempts.map((attempt) => [attempt.point.index, attempt]))
  const refused = Option.fromUndefinedOr(outcome.refused)
  const unreplied = Option.fromUndefinedOr(outcome.unreplied)
  const errors = Option.fromUndefinedOr(outcome.errors)

  return (point: ReplayTask.CompletionPoint): Grade => {
    const attempt = Option.fromUndefinedOr(byIndex.get(point.index))

    if (Option.isNone(attempt)) {
      if (Option.exists(refused, (indices) => indices.includes(point.index))) return "refused"

      if (Option.exists(unreplied, (indices) => indices.includes(point.index))) return "missing"

      return Option.isSome(errors) ? "failed" : "missing"
    }

    if (attempt.value.point.key !== point.key) return "unknown"

    if (Option.isNone(scorer)) return "inapplicable"

    const skipped = Option.fromUndefinedOr(attempt.value.skipped)
    const judge = Option.fromUndefinedOr(scorer.value.judge)

    if (Option.isSome(judge) && Option.exists(skipped, (names) => names.includes(judge.value))) return "skipped"

    const score = ReplayEnv.scoreOf(attempt.value.scores, check)

    if (Option.isSome(score)) return { score: score.value, attempt: attempt.value }

    return Option.isNone(skipped) ? "unknown" : "inapplicable"
  }
}

const coverageOf = (grade: Grade): Unscored | "scored" => Predicate.isString(grade) ? grade : "scored"

export interface Matchup {
  readonly source: ReplayEnv.Attempt
  readonly comparison: Option.Option<ReplayEnv.Attempt>
}

const selectedPair = (
  source: Grade,
  other: Option.Option<Grade>,
  minimum: Score.Score
): Option.Option<Matchup> => {
  if (Predicate.isString(source) || source.score < minimum) return Option.none()

  if (Option.isNone(other)) return Option.some({ source: source.attempt, comparison: Option.none() })

  if (Predicate.isString(other.value) || other.value.score >= minimum) return Option.none()

  return Option.some({ source: source.attempt, comparison: Option.some(other.value.attempt) })
}

export const compare = (
  points: ReadonlyArray<ReplayTask.CompletionPoint>,
  source: (point: ReplayTask.CompletionPoint) => Grade,
  whereFailed: Option.Option<(point: ReplayTask.CompletionPoint) => Grade>,
  minimum: Score.Score
) =>
  points.map((point) => {
    const grade = source(point)
    const other = Option.map(whereFailed, (against) => against(point))

    return {
      point: point.index,
      source: coverageOf(grade),
      comparison: Option.map(other, coverageOf),
      selected: selectedPair(grade, other, minimum)
    }
  })

const empty = (): Coverage => Record.map(Coverage.fields, () => 0)

export const emptyCoverage = (comparing: boolean) => ({
  source: empty(),
  comparison: comparing ? Option.some(empty()) : Option.none<Coverage>()
})

export const coverage = (
  matches: ReadonlyArray<ReturnType<typeof compare>[number]>,
  previous = emptyCoverage(false)
) => {
  const source = { ...previous.source }
  const comparison = { ...Option.getOrElse(previous.comparison, empty) }
  let comparing = Option.isSome(previous.comparison)

  for (const match of matches) {
    source[match.source]++

    if (Option.isSome(match.comparison)) {
      comparing = true
      comparison[match.comparison.value]++
    }
  }

  return { source, comparison: comparing ? Option.some(comparison) : Option.none<Coverage>() }
}

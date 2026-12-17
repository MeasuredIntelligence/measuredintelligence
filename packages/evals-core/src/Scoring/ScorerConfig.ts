import { Effect, Formatter, Record, Schema, Struct } from "effect"
import { ScorerName } from "../Ids.ts"
import * as Described from "../internal/described.ts"
import { askTwiceField, maxCharsField, toolsMatching, toolsShownField, TURNS } from "../internal/scoringFields.ts"
import * as Criterion from "../Verifiers/Criterion.ts"
import * as Score from "./Score.ts"
import * as TurnMatch from "./TurnMatch.ts"

export const Guidance = Schema.NonEmptyString.pipe(Schema.brand("Guidance")).annotate({ identifier: "Guidance" })

export type Guidance = typeof Guidance.Type

export const JudgeContext = Schema.Struct({
  messages: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotateKey({
    description: "How much of the session before the reply it is shown. 0: none, only the reply, with its tool calls " +
      "(and, for a `fromBaseline` judge, the baseline's reply). A number N: the system messages the session opens " +
      "with, its latest N messages, its opening request kept in view, then the reply. null: the system messages the " +
      "session opens with and the whole session, then the reply. It sees each tool call and its result; `tools` sets which tools' definitions it " +
      "sees. Default 20."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
  maxChars: maxCharsField,
  tools: toolsShownField
}).annotate({ identifier: "JudgeContext" })

export type JudgeContext = typeof JudgeContext.Type

const sides = {
  baseline: "the recorded turn, what production did there",
  reply: "the reply the subject gave in its place, which is what the judge grades"
}

const Side = Schema.Literals(Record.keys(sides))

export const TurnFilter = TurnMatch.TurnMatch.mapFields(Struct.assign({
  tools: toolsMatching(
    "The points it judges, by the tools called on the side `on` names: each value below matches that side's turn",
    "each must be one a task in the taskset calls, or, on the reply, one a task offers the agent",
    "every point, whatever either side called"
  ),
  final: Schema.NullOr(Schema.Boolean).annotateKey({
    description: "Whether it judges the point at the trace's last assistant turn: true for that point only, false " +
      "for every point before it, null for either. Default null. That turn is the trace's last, not the last point " +
      "`points` picks: where `points.tools` doesn't match it, it is no point, and true judges nothing. Under " +
      "`take: last`, where the last turn `points.tools` matches is the trace's last, false judges nothing."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  on: Side.annotateKey({
    description: "Which turn at each point `tools` matches:\n" + Described.values(Described.literals(sides)) +
      "\nDefault \"reply\". On the reply, a reply `tools` doesn't match isn't judged, even where production's turn " +
      "matches, and records no score there, so this judge never fails a call the reply leaves out: use \"baseline\" " +
      "for that. On the baseline, every reply where production's turn matches is judged, whatever the reply did. It " +
      "matters only where `tools` isn't null. `final` doesn't depend on it: it is the point's place in the trace."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed<typeof Side.Type>("reply")))
})).annotate({ identifier: "TurnFilter" })

export type TurnFilter = typeof TurnFilter.Type

const DEFAULT_CHOICES = [Criterion.Choice.make("no"), Criterion.Choice.make("yes")]

export const ChoiceMeaning = Schema.NonEmptyString.pipe(Schema.brand("ChoiceMeaning")).annotate({
  identifier: "ChoiceMeaning"
})

export type ChoiceMeaning = typeof ChoiceMeaning.Type

export const NOT_APPLICABLE = "n/a"

export const NotApplicable = Schema.NonEmptyString.pipe(Schema.brand("NotApplicable")).annotate({
  identifier: "NotApplicable"
})

export type NotApplicable = typeof NotApplicable.Type

export const ExplainedCriterion = Criterion.Criterion.mapFields(({ text }) => ({
  name: ScorerName.annotateKey({
    description: "Its name in its group, shown to the judge beside its text, and its score recorded on its own as " +
      "`<group>/<name>`, not counted toward the reply's score: make it say what it checks."
  }),
  text: text.check(Schema.isNonEmpty()).annotateKey({
    description: "What it checks in each reply, in your words, as one narrow statement a good reply meets " +
      "(\"Before issuing a refund, the assistant asks the user to confirm.\"). Say when it doesn't apply in " +
      "`notApplicable`, not here."
  }),
  weight: Score.Weight.annotateKey({
    description: "Its share of its group's score, beside the group's other criteria, from 0 to 1000. Default 1."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
  choices: Criterion.Choices.check(
    Schema.makeFilter((choices) =>
      choices.flatMap((choice, i) =>
        choice === NOT_APPLICABLE
          ? [{ path: [i], issue: `"${NOT_APPLICABLE}" is the judge's answer where a criterion doesn't apply` }]
          : []
      )
    )
  ).annotateKey({
    description: "The answers it takes, ordered worst to best. At each reply the judge picks exactly one of them (or " +
      "n/a, where `notApplicable` says when it doesn't apply, which records no score), and that choice is the " +
      "criterion's score: by its place in the list, worst 0, best 1, those between evenly spaced. So [no, yes] scores " +
      `0 or 1, and [no, partly, yes] 0, 0.5 or 1. At least 2, none twice, and none "${NOT_APPLICABLE}". Default ` +
      `${Formatter.format(DEFAULT_CHOICES)}: a yes-or-no check.`
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_CHOICES))),
  meanings: Schema.Record(Criterion.Choice, ChoiceMeaning).annotateKey({
    description: "What a reply that earns each choice looks like, by the choice, in your words; the judge is shown " +
      "each beside its choice. A choice may have none. Default {}: none."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  notApplicable: Schema.NullOr(NotApplicable).annotateKey({
    description: "When it doesn't apply to a reply, in your words (\"The reply changes no order.\"): the judge is " +
      "shown it beside the choices, and may answer n/a where it holds, which records no score for the criterion " +
      "there. Write it for a criterion that only some replies are about, and for one whose evidence the judge may " +
      "not be shown (\"The request the deletion acts on isn't shown.\"). Default null: it applies to every reply, so " +
      "the judge must pick one of its choices."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))
})).check(
  Schema.makeFilter(({ choices, meanings }) =>
    Record.keys(meanings).flatMap((choice) =>
      choices.includes(choice) ? [] : [{
        path: ["meanings", choice],
        issue: `"${choice}" is not one of the criterion's choices (${Described.listed(choices, "or")})`
      }]
    )
  )
).annotate({ identifier: "ExplainedCriterion" })

export type ExplainedCriterion = typeof ExplainedCriterion.Type

const criteriaIssues = (criteria: ReadonlyArray<ExplainedCriterion>): Array<Schema.FilterIssue> => {
  const seen = new Set<ScorerName>()

  const named = criteria.flatMap(({ name }, i) => {
    const repeated = seen.has(name)
    seen.add(name)

    return repeated ? [{ path: [i, "name"], issue: `"${name}" already names another criterion of the group` }] : []
  })

  const weighed = criteria.some(({ weight }) => weight > 0) ? [] : criteria.map((_, i) => ({
    path: [i, "weight"],
    issue: "every criterion of the group has weight 0, so its score would be nothing; give one a weight above 0"
  }))

  return [...named, ...weighed]
}

export const CriteriaSettings = Schema.Struct({
  turns: TurnFilter.annotateKey({ description: TURNS }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  context: JudgeContext.annotateKey({
    description: "How much of the session and of each message its prompt shows. Default {}: each key at its default."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  perCall: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotateKey({
    description: "How many of its criteria one judge call grades: 1 asks about each in a call of its own, one small " +
      "decision each, which judges most reliably; a larger number N grades them N at a time, and null all of them " +
      "in one call, for fewer calls. A reply's calls run a few at a time, fewer on a long session. Default 1."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
  criteria: Schema.NonEmptyArray(ExplainedCriterion).check(Schema.makeFilter(criteriaIssues)).annotateKey({
    description: "What it grades each reply against, each criterion on its own: its answer scores by its rank among " +
      "the criterion's choices, from 0 (the first) to 1 (the last). At least one, each of its own name, and not all " +
      "of weight 0."
  }),
  askTwice: askTwiceField
}).annotate({ identifier: "CriteriaSettings" })

export type CriteriaSettings = typeof CriteriaSettings.Type

export const criterionMetric = (group: ScorerName, criterion: ScorerName): ScorerName =>
  ScorerName.make(`${group}/${criterion}`)

const functionDescriptions = {
  match: "the same tool calls, with the same arguments, in any order",
  match_ordered: "the same tool calls, with the same arguments, in the same order",
  same_tools: "calls to the same tools, whatever their arguments"
}

export const FunctionName = Schema.Literals(Record.keys(functionDescriptions)).annotate({
  identifier: "ScoringFunctionName",
  description: Described.values(Described.literals(functionDescriptions))
})

export type FunctionName = typeof FunctionName.Type

const baselineJudgeDescriptions = {
  equivalence: "does the reply do what the baseline's did: the same answer, or the same tool calls in effect?",
  sensible_step: "is the reply a sensible next step in the session: progress on the request that follows the system " +
    "prompt and uses the tools fittingly, the baseline's step being one such step?"
}

export const JudgeName = Schema.Literals(Record.keys(baselineJudgeDescriptions)).annotate({
  identifier: "JudgeName",
  description: Described.values(Described.literals(baselineJudgeDescriptions))
})

export type JudgeName = typeof JudgeName.Type

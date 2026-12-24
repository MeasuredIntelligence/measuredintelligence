import {
  Criterion,
  Env,
  JudgeCall,
  Message,
  ModelCall,
  ReplayConfig,
  ReplayTurn,
  Response,
  Score,
  Time,
  Usage
} from "@measuredintelligence/evals-core/schemas"
import { BigDecimal, Equal, Match, Option, Schema, SchemaTransformation, Struct } from "effect"
import * as Pricing from "../Billing/Pricing.ts"
import {
  Bytes,
  CompletionPointKey,
  ModelId,
  NodeId,
  PromptId,
  RunId,
  ScorerName,
  TasksetAddress,
  WorkloadName
} from "../Ids.ts"
import * as Labels from "../Label/Labels.ts"
import * as Paging from "../Paging.ts"
import * as Retention from "../Trace/Retention.ts"
import * as TraceReading from "../Trace/TraceReading.ts"
import * as TraceRecording from "../Trace/TraceRecording.ts"
import * as OfflineReport from "./OfflineReport.ts"
import * as OfflineResult from "./OfflineResult.ts"
import * as Originals from "./Originals.ts"
import * as Taskset from "./Taskset.ts"
import * as Trials from "./Trials.ts"

const RunConfig = Schema.Struct({
  scoring: Schema.optional(Env.EnvConfig)
}).annotate({ identifier: "RunConfig" })

export const Status = Schema.Literals(["open", "running", "completed", "failed", "cancelled"]).annotate({
  identifier: "RunStatus"
})

export type Status = typeof Status.Type

export const Subjects = Schema.NonEmptyArray(Trials.Subject).check(Schema.isUnique())

const Tally = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const Agreement = Schema.Struct({ of: Tally, gave: Tally }).annotate({ identifier: "RunAgreement" })

export const TracesScored = Schema.Struct({ scored: Tally, of: Tally }).annotate({ identifier: "RunTracesScored" })

export const Budget = Schema.Struct({
  cap: Pricing.Usd.check(Schema.isGreaterThanBigDecimal(BigDecimal.fromBigInt(0n))),
  reachedAt: Schema.optional(Time.EpochMillis).annotateKey({
    description: "When the run's calls reached `cap`, which cancelled the run. Absent while they haven't."
  })
}).annotate({ identifier: "RunBudget" })

export type Budget = typeof Budget.Type

const Planned = Schema.Struct({
  trials: Tally,
  judgeCalls: Schema.Struct({
    certain: Tally.annotateKey({ description: "The calls made whatever the subjects reply and the judges answer." }),
    byReplies: Tally.annotateKey({
      description: "Up to this many more: the calls made only where a reply calls a tool a judge's `turns` look for " +
        "on the reply, and the third ask of each question a judge asks twice (`askTwice`), made only where its " +
        "first two answers differ."
    })
  })
}).annotate({ identifier: "RunPlanned" })

export type Planned = typeof Planned.Type

export const Run = Schema.Struct({
  lastErasure: Schema.optional(Retention.Change),
  id: RunId,
  kind: Taskset.Kind.annotate({
    description:
      "Its taskset's kind: `replay`, which Measured Intelligence replays and scores; `offline`, which a suite ran and " +
      "scored itself, and reported"
  }),
  taskset: TasksetAddress,
  source: Schema.optional(OfflineReport.Source).annotateKey({
    description: "Where an offline run's suite ran, as it said when it opened the run: `ci` or `local`. Absent " +
      "for a replay run, and for an offline run whose suite didn't say."
  }),
  key: Schema.optional(OfflineReport.RunKey).annotateKey({
    description: "The key an offline run's suite opened it by, which its processes share it by: the SDK sends the " +
      "CI's id for the workflow run, or one of its own. Absent for a replay run, and for an offline run opened " +
      "without one."
  }),
  subjects: Subjects,
  cancelledSubjects: Schema.optional(Schema.NonEmptyArray(Trials.Subject)).annotateKey({
    description: "The subjects cancelled while the run ran, some of `subjects` and never every one: their trials " +
      "not yet scoring were skipped, and those already scoring stopped. Those that finished first keep their " +
      "results, which cover only part of the run. A rescore of the run leaves them out. Absent when none was."
  }),
  config: RunConfig,
  rescores: Schema.optional(RunId).annotateKey({
    description: "The run this one rescores: it scored that run's replies again, asking no subject for one, so " +
      "only its judges were paid for, and each subject's `cost.replies` is what that run paid for them. Absent for " +
      "a run that asked for its own replies."
  }),
  scoringVersion: Schema.optional(Taskset.ScoringVersion),
  status: Status,
  createdAt: Time.EpochMillis,
  labels: Labels.Labels,
  replaces: Schema.optional(PromptId).annotateKey({
    description: "The original prompt the run's prompts replace: every subject, production included, is scored " +
      "only on the taskset's traces that open with it. Absent for a run that scores every trace."
  }),
  traces: Schema.optional(TracesScored).annotateKey({
    description: "How many of the taskset's traces the run scores, of how many it holds. Present with `replaces`."
  }),
  budget: Schema.optional(Budget).annotateKey({
    description: "The most the run's calls may cost. Once `spent` reaches it, the run is cancelled and its trials " +
      "already scoring are stopped within seconds; calls already sent are still answered and counted, so `spent` " +
      "can pass it. Absent for a run started without one."
  }),
  spent: Schema.optional(Pricing.Usd).annotateKey({
    description: "What the run's calls have cost so far, in USD, counted as each is made: every call it paid for, " +
      "its retried and failed trials' included. Absent for a run started before runs counted it."
  }),
  result: Schema.optional(OfflineResult.OfflineResult).annotateKey({
    description: "An offline run's result, stored as it completes: its scenarios' and checks' scores, and how many " +
      "passed. Absent for a replay run, and while an offline run is open."
  }),
  planned: Schema.optional(Planned).annotateKey({
    description: "How many trials the run makes, and how many judge calls they make before any is retried: " +
      "`certain` calls, and up to `byReplies` more. Its cost is about that many calls at what each costs, which a " +
      "reasoning judge varies. Present only in the answer to starting or rescoring it."
  })
}).annotate({ identifier: "Run" })

export type Run = typeof Run.Type

export const CreateInput = Schema.Struct({
  taskset: TasksetAddress,
  subjects: Subjects,
  scoring: Schema.optional(Env.EnvConfig),
  labels: Schema.optional(Labels.Labels),
  replaces: Schema.optional(PromptId),
  budget: Schema.optional(Budget.fields.cap)
}).annotate({ identifier: "CreateRun" })

export type CreateInput = typeof CreateInput.Type

export const RescoreInput = CreateInput.mapFields(Struct.pick(["scoring", "budget"])).annotate({
  identifier: "RescoreRun"
})

export type RescoreInput = typeof RescoreInput.Type

export const ResumeInput = CreateInput.mapFields(Struct.pick(["budget"])).annotate({ identifier: "ResumeRun" })

export type ResumeInput = typeof ResumeInput.Type

export const CancelSubjectInput = Schema.Struct({ subject: Trials.Subject }).annotate({
  identifier: "CancelRunSubject"
})

const BaselineTurnScores = Schema.Struct({
  baseline: ReplayTurn.Turn,
  scores: Score.Summary
}).annotate({ identifier: "BaselineTurnScores" })

const Progress = Schema.Struct({
  trials: Tally,
  completed: Tally,
  failed: Tally,
  refused: Tally.annotateKey({
    description: "Of those that failed, those whose subject's provider refused the request: each counts as a trace " +
      "scoring 0"
  }),
  states: Schema.Record(Trials.State, Tally).annotateKey({
    description: "While the run runs, its unfinished trials, counted by where each stands: queued (no delivery " +
      "started it yet), running, or retrying (a delivery failed, and it waits to be delivered again). All 0 once " +
      "the run ended."
  })
}).annotate({ identifier: "RunProgress" })

const Points = Schema.Struct({ of: Tally, replied: Tally, scored: Tally, empty: Tally }).annotate({
  identifier: "RunPoints"
})

const TraceCost = Schema.Struct({
  traces: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  total: Schema.Finite,
  median: Schema.Finite
}).annotate({ identifier: "RunTraceCost" })

export const PerTrace = Schema.TaggedUnion({
  Recorded: { cost: TraceCost },
  Estimated: { cost: TraceCost, ratio: Schema.Finite, points: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) }
}).annotate({ identifier: "RunPerTrace" })

export type PerTrace = typeof PerTrace.Type

const SubjectCost = Schema.Struct({
  replies: Schema.optional(Usage.Usage).annotateKey({
    description: "What the model calls that made its replies at the run's points cost, summed: a candidate's, the " +
      "calls the run made, or, in a rescore, those the run it rescores made; production's, the calls its traces " +
      "recorded there. Absent when none reported usage."
  }),
  perTrace: Schema.optional(PerTrace)
}).annotate({ identifier: "RunSubjectCost" })

export const Latency = Schema.Struct({
  calls: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  median: Time.Millis,
  p95: Time.Millis
}).annotate({ identifier: "RunLatency" })

const NotSentCount = Schema.Struct({
  notSent: ReplayTurn.NotSent,
  points: Tally
}).annotate({ identifier: "RunNotSentCount" })

const ScorerCoverage = Schema.Struct({
  scorer: ScorerName,
  ran: Tally,
  scored: Tally,
  notApplicable: Tally,
  filteredOut: Tally,
  cut: Schema.optional(Schema.Struct({ scored: Tally, notApplicable: Tally })).annotateKey({
    description:
      "Of `scored` and of `notApplicable`, the points where its judge or criteria group was shown a message or a " +
      "tool's definition cut at its `context.maxChars`. Messages left out of its `context.messages` window don't " +
      "count. A judge doesn't count what it can't see against the reply, so at a cut point it may pass or answer n/a " +
      "for that reason. 0 for a function, which sees no prompt. Absent when any of the subject's scored trials was " +
      "scored before Measured Intelligence recorded it."
  }),
  unseen: Schema.optional(Schema.Struct({ scored: Tally, notApplicable: Tally })).annotateKey({
    description:
      "Of `scored` and of `notApplicable`, the points where its judge or criteria group was shown an image its model " +
      "doesn't take: it was told where the image was and not to assess what depends on it, so it may have passed or " +
      "answered n/a for that reason. 0 for a function. Absent when any of the subject's scored trials was scored " +
      "before Measured Intelligence recorded it."
  }),
  disagreed: Schema.optional(Tally).annotateKey({
    description: "Of `ran`, the points where its judge or criteria group, asked each question twice (`askTwice`), " +
      "got answers that disagreed: for a group, on any of its criteria. Absent unless it asks twice, and on a " +
      "criterion's row: its verdicts' `agreed` show which of them disagreed."
  })
}).annotate({ identifier: "ScorerCoverage" })

export type ScorerCoverage = typeof ScorerCoverage.Type

const CheckScores = Schema.Struct({
  check: ScorerName,
  scores: Schema.optional(Score.Summary),
  none: Schema.Struct({ notRun: Tally, notApplicable: Tally })
}).annotate({ identifier: "CheckScores" })

const PromptTraces = Schema.Struct({ prompt: Schema.optional(PromptId), traces: Tally }).annotate({
  identifier: "RunPromptTraces"
})

const PlacementCounts = Schema.Struct({
  replaced: Tally,
  added: Tally,
  withLaterSystem: Tally,
  withPartsDropped: Tally
}).annotate({ identifier: "RunPlacementCounts" })

export const Ending = Schema.Literals([...Response.FinishReason.literals, "none"]).annotate({ identifier: "RunEnding" })

export type Ending = typeof Ending.Type

export const Endings = Schema.Record(Ending, Tally)

const SubjectReadout = Schema.Struct({
  subject: Trials.Subject,
  progress: Progress,
  points: Points,
  cost: SubjectCost,
  endings: Schema.optional(Endings).annotateKey({
    description: "How its replies at the run's points ended, counted over the same calls as `cost.replies`: " +
      "`length`, stopped unfinished at the token limit; `none`, with a finish reason verifiers doesn't keep (a content filter, a " +
      "refusal), or none. Absent while the run is running, and when it made no reply call."
  }),
  latency: Schema.optional(Latency).annotateKey({
    description: "How long the model calls that made its replies at the run's points took, over the same calls as " +
      "`cost.replies`: a candidate's, the calls the run made, or, in a rescore, those the run it rescores made; " +
      "production's, the calls its traces recorded there, as the gateway served them. Absent while the run is " +
      "running, and when none recorded its time."
  }),
  firstToken: Schema.optional(Latency).annotateKey({
    description: "How long the same calls took from their request to their first generated output (text, reasoning, " +
      "a tool call or audio), over those that streamed: a candidate's, which the run asks for streamed; " +
      "production's, as the gateway served them, only those its client streamed. Absent while the run is running, " +
      "and when none streamed."
  }),
  episodes: Schema.optional(Score.Summary),
  scorers: Schema.Array(Score.ScorerScores),
  coverage: Schema.optional(Schema.Array(ScorerCoverage)).annotateKey({
    description: "Per turn: where each attempt-scope scorer that scores the subject's replies ran (a candidate's, " +
      "every one; production's, its criteria groups and their criteria), in the config's order, every one listed " +
      "even where it never scored: of the points the subject replied at in its scored trials, those it ran at, " +
      "split into those it scored and those it answered n/a at, and those its `turns` filtered out, with no judge " +
      "call. Absent when the subject replied at no point, and when any of its scored trials was scored before " +
      "Measured Intelligence recorded where each scorer ran: a rescore of the run judges its replies again, and records it on the " +
      "new run."
  }),
  baselineTurns: Schema.Array(BaselineTurnScores),
  replies: Schema.optional(Score.Summary),
  trajectory: Schema.optional(Score.Summary),
  checks: Schema.Array(CheckScores).annotateKey({
    description: "Per trace: each check whose scorer scores the subject's replies, and for a candidate each `calls` " +
      "check, in the config's order, `episode.rewards`' then `episode.metrics`', with its scores (absent when it " +
      "scored no trace), and how many traces it has no score in: `notRun`, where its scorer's `turns` left out every " +
      "point, a `calls` check's tools were called by production at none, or the trace had none, so no judge was " +
      "called for it; `notApplicable`, where its scorer ran and recorded no score at any point: each criterion " +
      "answered n/a, or a function found nothing to compare. A check's `whenNone` gives such a trace a score instead."
  }),
  notSent: Schema.optional(Schema.NonEmptyArray(NotSentCount)).annotateKey({
    description: "Each setting production's calls ran at that the subject's replies weren't asked at, so it replied " +
      "at its default, and at how many of the points it replied at, in its scored trials: `Unsupported`, a " +
      "capability its model's provider doesn't take; `Unreadable`, a key of the recorded call's sampling Measured Intelligence " +
      "doesn't read. Absent when it was asked at every one, as production always is."
  }),
  prompts: Schema.optional(Schema.Array(PromptTraces)).annotateKey({
    description:
      "The system prompts the subject's replies were asked under, each with how many of its finished trials' " +
      "traces, read from what each reply was sent: the most traces first, and those that opened with no system " +
      "prompt (no `prompt`) last. Production's and a model's own are the traces' originals; a model under a prompt's, " +
      "that prompt. Absent while the run is running."
  }),
  placement: Schema.optional(PlacementCounts).annotateKey({
    description: "For a model under a prompt, how its prompt went into the traces of its finished trials that " +
      "replied at a point or more (a trial with no reply sent nothing): how many it " +
      "replaced the system prompt of, how many it was added in front of, how many kept a later system message, and " +
      "how many opened with a system message of several parts, replaced whole, its later parts not sent. Absent for " +
      "any other subject, and while the run is running."
  })
}).annotate({ identifier: "SubjectReadout" })

export type SubjectReadout = typeof SubjectReadout.Type

const FailedTrial = Schema.Struct({
  task: Taskset.Member,
  subject: Trials.Subject,
  errors: ReplayConfig.Errors,
  refused: Schema.Boolean
}).annotate({ identifier: "RunFailedTrial" })

const RetryingTrial = FailedTrial.mapFields((fields) => ({
  ...Struct.omit(fields, ["refused"]),
  errors: Schema.optional(ReplayConfig.Errors),
  attempts: Tally,
  deliveries: Tally,
  retryAt: Time.EpochMillis
})).annotate({ identifier: "RunRetryingTrial" })

export const Activity = Schema.Struct({
  health: Trials.Health,
  lastAt: Time.EpochMillis,
  judgeCalls: Tally
}).annotate({ identifier: "RunActivity" })

export type Activity = typeof Activity.Type

const RunCost = Schema.Struct({ judges: Schema.optional(Usage.Usage) }).annotate({ identifier: "RunCost" })

const SubjectProjection = Schema.Struct({
  subject: Trials.Subject,
  trials: Tally,
  perTrial: Pricing.Usd,
  cost: Pricing.Usd
}).annotate({
  identifier: "RunSubjectProjection",
  description: "A subject's `trials` left, and estimates, in USD, of what one of them (`perTrial`) and all of them " +
    "(`cost`) would cost: what its finished trials' own calls cost, per trial: their judges', and their replies' " +
    "when the run paid for them. A subject with no finished trial is priced at the mean `perTrial` of the subjects " +
    "of its type (production, or a candidate) that have one, or, with none, at what the run spent per finished trial. " +
    "A candidate whose finished trials made no paid call (its provider refused every one) is priced at what they " +
    "cost: if its provider keeps refusing, that is what more trials would cost."
})

export const Projection = Schema.Struct({
  trials: Tally,
  cost: Pricing.Usd,
  budget: Pricing.Usd,
  subjects: Schema.Array(SubjectProjection).annotateKey({
    description: "Each subject with trials left, in the run's order, with its estimated cost per trial and in all."
  })
}).annotate({
  identifier: "RunProjection",
  description:
    "The `trials` a run's budget left, an estimate, in USD, of what they would cost (`cost`), and a budget " +
    "that would likely finish the run, what it spent included, from that estimate (`budget`): to resume it within."
})

export type Projection = typeof Projection.Type

const ReplayRun = Run.mapFields(Struct.assign({ kind: Schema.Literal("replay") })).annotate({ identifier: "ReplayRun" })

export const Readout = Schema.Struct({
  run: ReplayRun,
  points: Schema.optional(ReplayConfig.Points).annotateKey({
    description: "Which turns of each trace the run's scoring config picked as completion points. Present on every " +
      "replay readout."
  }),
  progress: Progress,
  scorers: Schema.Array(ScorerName),
  subjects: Schema.Array(SubjectReadout),
  failed: Schema.Array(FailedTrial).annotateKey({
    description: "The trials that failed, the first 20 in the order its taskset lists their tasks: `progress.failed` " +
      "counts them all."
  }),
  activity: Schema.optional(Activity).annotateKey({ description: "How the run is doing. Present while it runs." }),
  retrying: Schema.Array(RetryingTrial).annotateKey({
    description: "The trials waiting to be delivered again, the first 20, each with why its last delivery failed: " +
      "`progress.states.retrying` counts them all. Empty once the run ended."
  }),
  cost: RunCost,
  projection: Schema.optional(Projection).annotateKey({
    description: "For a run its budget cancelled, an estimate of what scoring the trials it left would cost: what " +
      "each subject's finished trials, failed ones included, cost per trial, times its trials left. Calls of trials " +
      "still scoring when the budget stopped the run, and of deliveries that were retried, count toward its " +
      "`budget` but not `perTrial`. A trial's cost varies, a reasoning model's most, so it is a guide, not a quote. " +
      "Absent for any other run, and for one with no trial finished or none left."
  })
}).annotate({ identifier: "RunReadout" })

export type Readout = typeof Readout.Type

export { RunNotFound as NotFound, RunSubjectNotInPool as SubjectNotInPool } from "../Errors.ts"

export class NotReplay extends Schema.TaggedError<NotReplay>()("RunNotReplay", {
  run: RunId
}, { httpApiStatus: 409 }) {}

export class NotRunning extends Schema.TaggedError<NotRunning>()("RunNotRunning", {
  run: RunId,
  status: Status
}, { httpApiStatus: 409 }) {}

export class NotCancelled extends Schema.TaggedError<NotCancelled>()("RunNotCancelled", {
  run: RunId,
  status: Status
}, { httpApiStatus: 409 }) {}

export class NotResumable extends Schema.TaggedError<NotResumable>()("RunNotResumable", {
  run: RunId
}, { httpApiStatus: 409 }) {}

export class BudgetTooLow extends Schema.TaggedError<BudgetTooLow>()("RunBudgetTooLow", {
  run: RunId,
  spent: Pricing.Usd,
  budget: Budget.fields.cap
}, { httpApiStatus: 409 }) {}

export class SourceNotCompleted extends Schema.TaggedError<SourceNotCompleted>()("RunSourceNotCompleted", {
  run: RunId,
  status: Status
}, { httpApiStatus: 409 }) {}

export class PointsNotCovered extends Schema.TaggedError<PointsNotCovered>()("RunPointsNotCovered", {
  run: RunId,
  source: ReplayConfig.Points,
  asked: ReplayConfig.Points
}, { httpApiStatus: 400 }) {}

const Shared = Schema.Struct({ prompt: PromptId, share: Schema.Number }).annotate({ identifier: "RunPromptShared" })

const Replaceable = Originals.Original.mapFields((fields) => ({ ...fields, shared: Schema.Array(Shared) })).annotate({
  identifier: "RunReplaceableOriginal"
})

const Alternate = Schema.Struct({ prompt: PromptId, closest: Schema.optional(PromptId) }).annotate({
  identifier: "RunAlternatePrompt"
})

export class ReplacesNeeded extends Schema.TaggedError<ReplacesNeeded>()("RunReplacesNeeded", {
  taskset: TasksetAddress,
  subjects: Subjects,
  originals: Schema.Array(Replaceable),
  none: Tally,
  alternates: Schema.Array(Alternate),
  closest: Schema.optional(PromptId)
}, { httpApiStatus: 409 }) {}

export class ReplacesInvalid extends Schema.TaggedError<ReplacesInvalid>()("RunReplacesInvalid", {
  replaces: PromptId,
  reason: Schema.Literals(["NoPromptedSubject", "NotAnOriginal"])
}, { httpApiStatus: 422 }) {}

export class ScoringMissing extends Schema.TaggedError<ScoringMissing>()("RunScoringMissing", {
  taskset: TasksetAddress
}, { httpApiStatus: 400 }) {}

const TooLongTask = Schema.Struct({ task: Taskset.Member, bytes: Bytes }).annotate({ identifier: "RunTooLongTask" })

export class TaskTooLong extends Schema.TaggedError<TaskTooLong>()("RunTaskTooLong", {
  tasks: Schema.NonEmptyArray(TooLongTask),
  ceiling: Bytes
}, { httpApiStatus: 422 }) {}

export class NothingToScore extends Schema.TaggedError<NothingToScore>()("RunNothingToScore", {
  taskset: TasksetAddress
}, { httpApiStatus: 400 }) {}

export const overBudget = (
  run: Run,
  cap: Option.Option<Budget["cap"]> = Option.fromUndefinedOr(run.budget?.cap)
): Option.Option<Pricing.Usd> =>
  Option.filter(
    Option.fromUndefinedOr(run.spent),
    (spent) => Option.exists(cap, (most) => BigDecimal.isGreaterThanOrEqualTo(spent, most))
  )

export const isCancelled = (run: Run, subject: Trials.Subject): boolean =>
  run.cancelledSubjects?.some((each) => Equal.equals(each, subject)) === true

export const Filter = Schema.Struct({
  workload: Schema.optional(WorkloadName),
  taskset: Schema.optional(TasksetAddress),
  label: Schema.optional(Labels.Filters),
  status: Schema.optional(Status),
  source: Schema.optional(OfflineReport.Source),
  kind: Schema.optional(Taskset.Kind).annotateKey({ description: "Only runs of this kind: `replay` or `offline`." }),
  model: Schema.optional(Trials.Named).annotateKey({
    description: "Only runs with a subject of this model (asked under any prompt), or `production`: an offline " +
      "run's one subject is the model its suite ran on."
  }),
  since: Schema.optional(Time.EpochMillis).annotateKey({ description: "Only runs started at or after it." }),
  sort: Schema.optional(Paging.ByTime)
}).annotate({ identifier: "RunFilter" })

export type Filter = typeof Filter.Type

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("RunCursorNotFound", {
  cursor: RunId
}, { httpApiStatus: 404 }) {}

export const TURNS: ReadonlyArray<ReplayTurn.Turn> = ReplayTurn.TurnKind.literals.flatMap((kind) =>
  [false, true].map((final) => ({ kind, final }))
)

export const Scored = Schema.Struct({
  subject: Trials.Subject,
  model: ModelId,
  episodes: Score.Summary
}).annotate({ identifier: "RunScored" })

export type Scored = typeof Scored.Type

export const Moved = Progress.mapFields(Struct.pick(["trials", "completed"])).annotate({ identifier: "RunMoved" })

export const Passes = OfflineResult.Progress.mapFields(Struct.pick(["passed", "failed", "lastReportedAt"])).annotate({
  identifier: "RunPasses"
})

export const Summary = Schema.Struct({
  run: Run,
  progress: Moved.annotate({
    description: "How far it got: a replay run's trials planned and those with a result; an offline run's runs of " +
      "scenarios reported, in both counts"
  }),
  activity: Schema.optional(Activity),
  passes: Schema.optional(Passes).annotateKey({
    description: "An offline run's: how many runs of its scenarios passed and failed by its suite's verdict, and " +
      "when its last report came. A completed run's are its stored result's."
  }),
  top: Schema.optional(Scored).annotateKey({
    description: "A completed replay run's best candidate by mean score; an offline run's one model, by its " +
      "scenarios' scores, absent until one has a reward."
  }),
  serving: Schema.optional(Scored),
  alsoServing: Schema.Array(ModelId)
}).annotate({ identifier: "RunSummary" })

export type Summary = typeof Summary.Type

export const Page = Paging.page("RunPage", Summary, RunId)

export type Page = typeof Page.Type

export const Window = Schema.Struct({
  running: Schema.Array(Summary),
  finished: Schema.Array(Summary),
  more: Schema.Boolean
}).annotate({ identifier: "RunWindow" })

export type Window = typeof Window.Type

export const WINDOW_LIMIT = 300

export const WindowLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: WINDOW_LIMIT })).annotate({
  identifier: "RunWindowLimit"
})

export const Judgment = Schema.Struct({
  check: ScorerName,
  verdict: Schema.optional(Criterion.Choice),
  score: Schema.NullOr(Score.Score),
  reason: Schema.optional(Score.Reason),
  agreed: Schema.optional(Agreement)
}).annotate({ identifier: "RunJudgment" })

export type Judgment = typeof Judgment.Type

export const Verdict = Judgment.mapFields((fields) => ({
  trace: TraceRecording.PublicId,
  branch: NodeId,
  point: Schema.optional(ReplayTurn.MessageIndex),
  subject: Trials.Subject,
  ending: Schema.optional(Ending).annotateKey({
    description: "How the reply it judged ended: its call's finish reason, or `none` where the call stated one " +
      "verifiers doesn't keep (a content filter, a refusal), or none. Absent for a check of the whole trace, and " +
      "where the reply's call wasn't found."
  }),
  ...fields
})).annotate({ identifier: "RunVerdict" })

export type Verdict = typeof Verdict.Type

const Checked = Judgment.mapFields(Struct.assign({ call: Schema.optional(JudgeCall.JudgeCall) })).annotate({
  identifier: "RunCheck"
})

export const VerdictFilter = Schema.Struct({
  check: Schema.optional(ScorerName),
  verdict: Schema.optional(Criterion.Choice),
  below: Schema.optional(Score.Score),
  subject: Schema.optional(Trials.Named),
  prompt: Schema.optional(PromptId),
  trace: Schema.optional(TraceReading.Ref),
  disagreed: Schema.optional(Schema.Literal(true))
}).check(Schema.makeFilter(({ prompt, subject }) =>
  prompt === undefined
  || Option.exists(
    Option.fromUndefinedOr(subject),
    Match.valueTags({ candidate: () => true, production: () => false })
  )
  || "a prompt narrows a candidate: send it with the candidate's model as `subject`"
)).annotate({ identifier: "RunVerdictFilter" })

export type VerdictFilter = typeof VerdictFilter.Type

export const VerdictPage = Paging.pageWith("RunVerdictPage", Verdict, Trials.Id, { kind: Schema.Literal("replay") })

export type VerdictPage = typeof VerdictPage.Type

export class TraceNotFound extends Schema.TaggedError<TraceNotFound>()("RunTraceNotFound", {
  run: RunId,
  trace: TraceReading.Ref
}, { httpApiStatus: 404 }) {}

export class CheckNotFound extends Schema.TaggedError<CheckNotFound>()("RunCheckNotFound", {
  run: RunId,
  check: ScorerName
}, { httpApiStatus: 404 }) {}

export class SubjectNotFound extends Schema.TaggedError<SubjectNotFound>()("RunSubjectNotFound", {
  run: RunId,
  subject: Trials.Subject
}, { httpApiStatus: 404 }) {}

export class VerdictNotFound extends Schema.TaggedError<VerdictNotFound>()("RunVerdictNotFound", {
  run: RunId,
  verdict: Criterion.Choice,
  check: Schema.optional(ScorerName),
  answers: Schema.Array(Criterion.Choice)
}, { httpApiStatus: 404 }) {}

export class VerdictCursorNotFound extends Schema.TaggedError<VerdictCursorNotFound>()("RunVerdictCursorNotFound", {
  cursor: Trials.Id
}, { httpApiStatus: 404 }) {}

const Reply = Schema.Struct({
  subject: Trials.Subject,
  message: Message.Assistant,
  call: ModelCall.ModelCall,
  checks: Schema.Array(Checked),
  placement: Schema.optional(ReplayTurn.Placement)
}).annotate({ identifier: "RunReply" })

const PointDetail = Schema.Struct({
  point: ReplayTurn.MessageIndex,
  input: Schema.Array(Message.Message),
  baseline: Message.Assistant,
  replies: Schema.Array(Reply)
}).annotate({ identifier: "RunPointDetail" })

const TrialDetail = Schema.Struct({
  subject: Trials.Subject,
  score: Schema.optional(Score.Score),
  firstDivergence: Schema.NullOr(ReplayTurn.MessageIndex),
  unreplied: Schema.optional(Schema.NonEmptyArray(ReplayTurn.MessageIndex)),
  refused: Schema.optional(Schema.NonEmptyArray(ReplayTurn.MessageIndex)),
  errors: Schema.optional(ReplayConfig.Errors),
  checks: Schema.Array(Checked)
}).annotate({ identifier: "RunTrialDetail" })

const BranchDetail = Schema.Struct({
  branch: NodeId,
  trials: Schema.Array(TrialDetail),
  points: Schema.Array(PointDetail)
}).annotate({ identifier: "RunBranchDetail" })

export const TraceDetail = Schema.Struct({
  run: RunId,
  trace: TraceRecording.PublicId,
  branches: Schema.NonEmptyArray(BranchDetail)
}).annotate({ identifier: "RunTraceDetail" })

export type TraceDetail = typeof TraceDetail.Type

export const TracePage = Paging.pageWith("RunTracePage", TraceDetail, TraceRecording.PublicId, {
  kind: Schema.Literal("replay")
})

export type TracePage = typeof TracePage.Type

export const EPISODES_PAGE = 25

export const EPISODES_PAGE_MAX = 100

export const EpisodesLimit = Schema.String.check(Schema.isPattern(/^[1-9][0-9]*$/u)).pipe(
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)), SchemaTransformation.numberFromString)
).annotate({ identifier: "RunEpisodesLimit" })

export const ReplyRef = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[0-9a-f]{32}\.[0-9a-f]{32}$/)
).pipe(
  Schema.decodeTo(
    Schema.Struct({ run: RunId, trial: Trials.Id, point: CompletionPointKey }),
    SchemaTransformation.transform({
      decode: (text) => {
        const [run = "", trial = "", point = ""] = text.split(".")

        return { run, trial, point }
      },
      encode: ({ point, run, trial }) => `${run}.${trial}.${point}`
    })
  )
).annotate({ identifier: "RunReplyRef" })

export type ReplyRef = typeof ReplyRef.Type

export class ReplyNotFound extends Schema.TaggedError<ReplyNotFound>()("RunReplyNotFound", {
  reply: ReplyRef
}, { httpApiStatus: 404 }) {}

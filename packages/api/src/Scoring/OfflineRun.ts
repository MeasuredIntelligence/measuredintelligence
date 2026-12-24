import { JudgeCall, ReplayConfig, Score, Trace } from "@measuredintelligence/evals-core/schemas"
import { Schema, SchemaTransformation, Struct } from "effect"
import * as Pricing from "../Billing/Pricing.ts"
import { ModelId, RunId, ScorerName, SessionId, WorkloadName } from "../Ids.ts"
import * as Paging from "../Paging.ts"
import * as TraceReading from "../Trace/TraceReading.ts"
import * as TraceRecording from "../Trace/TraceRecording.ts"
import * as OfflineReport from "./OfflineReport.ts"
import * as OfflineResult from "./OfflineResult.ts"
import * as Run from "./Run.ts"
import * as Taskset from "./Taskset.ts"
import * as Trials from "./Trials.ts"

const Tally = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const ScenarioPrefix = Schema.NonEmptyString.check(Schema.isMaxLength(512)).pipe(
  Schema.brand("ScenarioPrefix")
).annotate({ identifier: "ScenarioPrefix" })

export type ScenarioPrefix = typeof ScenarioPrefix.Type

export const Wiring = Schema.Struct({
  traces: Schema.Struct({
    recorded: Tally,
    of: Tally,
    waiting: Tally.annotateKey({
      description: "Of the results without their calls, those reported under 2 minutes ago, whose calls may still " +
        "reach Measured Intelligence: a session's calls reach it about 30 seconds after its last."
    })
  }).annotate({
    identifier: "OfflineRunTraces",
    description: "Of the results the run's suite reported (`of`), how many have their agent's calls recorded, under " +
      "the run's workload (`recorded`). A result without its calls means the agent's client didn't send the " +
      "run's headers."
  }),
  unreported: Tally.annotateKey({
    description: "Sessions whose calls carried the run's `x-measured-eval` header, under any workload, that have no " +
      "result: no report named them. The harness stopped before reporting, the agent names its own sessions, or " +
      "another client sends the run's headers"
  }),
  otherModel: Tally.annotateKey({
    description: "Sessions of the run's workload served another model than the run's: a header written by hand"
  }),
  ids: Schema.optional(Schema.Struct({ new: Tally, of: Tally })).annotateKey({
    description: "Of the run's scenarios (`of`), those its suite first held since the run opened (`new`): every one " +
      "new on each run means the suite's ids aren't stable. Absent while the suite held no scenario before the run."
  })
}).annotate({ identifier: "OfflineRunWiring" })

export type Wiring = typeof Wiring.Type

export const Served = Schema.Struct({
  workload: WorkloadName,
  sessions: Tally,
  models: Schema.Array(ModelId),
  calls: Tally,
  cost: Pricing.Usd
}).annotate({ identifier: "OfflineRunWorkload" })

const Offline = Run.Run.mapFields(Struct.assign({ kind: Schema.Literal("offline") })).annotate({
  identifier: "OfflineRun"
})

export const Readout = Schema.Struct({
  run: Offline,
  ...OfflineResult.OfflineResult.fields,
  wiring: Wiring,
  cost: Pricing.Usd.annotateKey({
    description: "What the sessions of the run's workload cost, in USD: the one cost runs on different models " +
      "compare on. A session reaches Measured Intelligence about 30 seconds after its last call."
  }),
  others: Schema.Array(Served).annotateKey({
    description: "Each other workload the run's scenarios called, by name: its sessions, the models that served " +
      "them, and their calls and cost, which `cost` leaves out"
  })
}).annotate({ identifier: "OfflineRunReadout" })

export type Readout = typeof Readout.Type

export const AnyReadout = Schema.Union([Run.Readout, Readout])

export type AnyReadout = typeof AnyReadout.Type

export const kindFilters = {
  replay: ["verdict", "subject", "prompt", "trace", "disagreed"],
  offline: ["scenario", "failed"]
} as const satisfies Record<Taskset.Kind, ReadonlyArray<string>>

const FilterName = Schema.Literals([...kindFilters.replay, ...kindFilters.offline]).annotate({
  identifier: "RunFilterName"
})

export type FilterName = typeof FilterName.Type

export class FilterNotApplicable extends Schema.TaggedError<FilterNotApplicable>()("RunFilterNotApplicable", {
  run: RunId,
  filter: FilterName,
  kind: Taskset.Kind
}, { httpApiStatus: 400 }) {}

export class NotOffline extends Schema.TaggedError<NotOffline>()("RunNotOffline", {
  run: RunId
}, { httpApiStatus: 400 }) {}

export class CheckNotReported extends Schema.TaggedError<CheckNotReported>()("OfflineRunCheckNotReported", {
  run: RunId,
  check: ScorerName
}, { httpApiStatus: 404 }) {}

export class PassedNotReported extends Schema.TaggedError<PassedNotReported>()("OfflineRunPassedNotReported", {
  run: RunId
}, { httpApiStatus: 409 }) {}

export const Verdict = Run.Judgment.mapFields((fields) => ({
  trace: TraceRecording.PublicId,
  ...Trials.Repeat.fields,
  subject: Trials.Subject,
  passed: Schema.optional(Schema.Boolean),
  ...fields
})).annotate({ identifier: "OfflineRunVerdict" })

export type Verdict = typeof Verdict.Type

export const VerdictFilter = Schema.Struct({
  ...Struct.pick(Run.VerdictFilter.fields, ["check", "below"]),
  scenario: Schema.optional(ScenarioPrefix),
  failed: Schema.optional(Schema.Literal(true))
}).annotate({ identifier: "OfflineRunVerdictFilter" })

export type VerdictFilter = typeof VerdictFilter.Type

export const VerdictPage = Paging.pageWith("OfflineRunVerdictPage", Verdict, Trials.Id, {
  kind: Schema.Literal("offline")
})

export type VerdictPage = typeof VerdictPage.Type

export const Repeat = Schema.Struct({
  trace: TraceRecording.PublicId,
  ...Trials.Repeat.fields,
  passed: Schema.optional(Schema.Boolean),
  score: Schema.optional(Score.Score).annotateKey({
    description: "The weighted mean of its rewards. Absent when none ran."
  }),
  recorded: Schema.Boolean.annotateKey({
    description:
      "Whether its session's calls under the run's workload reached Measured Intelligence: `false` when they haven't yet " +
      "(about 30 seconds after its last call), or when none carried the run's headers"
  })
}).annotate({ identifier: "OfflineRunRepeat" })

export type Repeat = typeof Repeat.Type

export const RepeatPage = Paging.pageWith("OfflineRunRepeatPage", Repeat, TraceRecording.PublicId, {
  kind: Schema.Literal("offline")
})

export type RepeatPage = typeof RepeatPage.Type

export const SessionTrace = Schema.Struct({
  trace: TraceRecording.PublicId,
  workload: WorkloadName,
  model: Schema.optional(ModelId),
  calls: Schema.optional(Tally),
  cost: Schema.optional(Pricing.Usd)
}).annotate({ identifier: "OfflineRunSessionTrace" })

const Unreported = Schema.Struct({
  session: SessionId,
  traces: Schema.Array(SessionTrace)
}).annotate({ identifier: "OfflineRunUnreported" })

export const UnreportedPage = Paging.page("OfflineRunUnreportedPage", Unreported, SessionId)

export type UnreportedPage = typeof UnreportedPage.Type

export const RepeatDetail = Schema.Struct({
  run: RunId,
  ...Struct.omit(Repeat.fields, ["recorded"]),
  subject: Trials.Subject,
  task: OfflineReport.Task,
  checks: Schema.Array(Run.Judgment),
  metrics: Trace.Metrics,
  errors: Schema.optional(ReplayConfig.Errors),
  judgeCalls: Schema.Array(JudgeCall.JudgeCall),
  recorded: Schema.optional(TraceReading.Detail).annotateKey({
    description: "Its session as recorded under the run's workload, as `GET /traces/:trace` reads it. Absent until " +
      "its calls reach Measured Intelligence, about 30 seconds after its last, and when none carried the run's headers."
  }),
  others: Schema.Array(SessionTrace).annotateKey({
    description: "Its session's traces under each other workload its calls named, read whole by `GET /traces/:trace`"
  })
}).annotate({ identifier: "OfflineRunRepeatDetail" })

export type RepeatDetail = typeof RepeatDetail.Type

export const ReplyRef = Schema.String.check(
  Schema.isPattern(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tr_[0-9a-f]{16}(?::[0-9]+)?$/
  )
).pipe(
  Schema.decodeTo(
    Schema.Struct({ run: RunId, branch: TraceReading.Ref }),
    SchemaTransformation.transform({
      decode: (text) => {
        const dot = text.indexOf(".")

        return { run: text.slice(0, dot), branch: text.slice(dot + 1) }
      },
      encode: ({ branch, run }) => `${run}.${branch}`
    })
  )
).annotate({ identifier: "OfflineRunReplyRef" })

export type ReplyRef = typeof ReplyRef.Type

export class ReplyNotFound extends Schema.TaggedError<ReplyNotFound>()("OfflineRunReplyNotFound", {
  reply: ReplyRef
}, { httpApiStatus: 404 }) {}

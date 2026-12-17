import { JudgeCall, ModelCall, Score, TaskData, Trace } from "@measuredintelligence/evals-core/schemas"
import { Schema, Struct } from "effect"
import {
  ModelId,
  PublicId,
  RepeatIndex,
  RunId,
  ScenarioId,
  ScorerName,
  SessionId,
  TasksetAddress
} from "../internal/reportIds.ts"
import * as Labels from "../Label/Labels.ts"

export const RunKey = Schema.NonEmptyString.check(Schema.isMaxLength(200)).pipe(Schema.brand("OfflineRunKey"))
  .annotate({ identifier: "OfflineRunKey" })

export type RunKey = typeof RunKey.Type

export const Source = Schema.Literals(["ci", "local"]).annotate({ identifier: "OfflineRunSource" })

export type Source = typeof Source.Type

export const Open = Schema.Struct({
  taskset: TasksetAddress.annotateKey({
    description: "`<workload>/<taskset>`: the workload the suite's agent serves, which must exist, and the suite's " +
      "taskset, which its first run creates"
  }),
  model: Schema.optional(ModelId).annotateKey({
    description: "The model the run's agent is served, any of the workload's pool. Absent, the workload's primary " +
      "as the run opens."
  }),
  labels: Schema.optional(Labels.Labels),
  key: Schema.optional(RunKey).annotateKey({
    description: "The key the suite's processes share the run by. Opened with the same key, taskset and model, " +
      "each opens the same run, one opener more, open again if it had completed; it completes once each has " +
      "closed it. Absent, the run is this opener's alone."
  }),
  source: Schema.optional(Source).annotateKey({
    description: "Where the suite ran: `ci`, or `local` for anywhere else. A suite's history leaves local runs " +
      "out unless asked for them. Absent, it counts as not local."
  })
}).annotate({ identifier: "OpenOfflineRun" })

export type Open = typeof Open.Type

export const OpenerId = Schema.String.check(Schema.isUUID(4)).pipe(Schema.brand("OfflineRunOpenerId")).annotate({
  identifier: "OfflineRunOpenerId"
})

export type OpenerId = typeof OpenerId.Type

export const Opened = Schema.Struct({
  run: RunId,
  model: ModelId,
  opener: OpenerId.annotateKey({
    description: "This open's opener: send it to close the run. A run opened by key completes once each of its " +
      "openers has closed it."
  })
}).annotate({
  identifier: "OfflineRunOpened",
  description: "The run opened: its id, the model it serves its workload, and this open's opener, which closes it."
})

export type Opened = typeof Opened.Type

export const Close = Schema.Struct({ opener: OpenerId }).annotate({ identifier: "CloseOfflineRun" })

export type Close = typeof Close.Type

export const Task = Schema.StructWithRest(
  TaskData.TaskData.schema.mapFields(Struct.assign({ id: ScenarioId })),
  TaskData.TaskData.records
).annotate({ identifier: "OfflineTask" })

export type Task = typeof Task.Type

const Reward = Trace.Reward.mapFields((fields) => ({
  ...fields,
  score: Score.Score,
  weight: Schema.optionalKey(Score.Weight)
})).annotate({ identifier: "OfflineReward" })

const Rewards = Schema.Record(ScorerName, Schema.NullOr(Reward)).annotate({
  identifier: "OfflineRewards",
  description: "Each reward by its name: a score from 0 (fails) to 1 (passes), and a weight from 0 to 1000, 1 when " +
    "absent; `null` for one that didn't run. A suite that scores on another scale divides by it; what else it " +
    "measures is a metric, which has no bound. The scenario's score is their weighted mean."
})

export const OfflineReport = Schema.Struct({
  session: SessionId.annotateKey({
    description: "The session its model calls carried, `x-session-id`: one per run of a scenario"
  }),
  task: Task,
  passed: Schema.optional(Schema.Boolean).annotateKey({
    description: "The harness's own verdict on the scenario. Absent, the run reads its scores alone."
  }),
  rewards: Rewards,
  metrics: Schema.optional(Trace.Metrics),
  reasons: Schema.optional(Schema.Record(ScorerName, Score.Reason)).annotateKey({
    description: "Why each score was given, by the name of its reward or metric"
  }),
  judgeCalls: Schema.optional(Schema.Array(JudgeCall.JudgeCall)).annotateKey({
    description: "Each judge exchange behind the scores, as verifiers records it"
  }),
  errors: Schema.optional(Schema.Array(ModelCall.Error)).annotateKey({
    description: "What failed while the scenario ran, as verifiers records an error"
  })
}).annotate({ identifier: "OfflineReport" })

export type OfflineReport = typeof OfflineReport.Type

export const MAX_REPORTS = 100

export const MAX_REQUEST_BYTES = 8 * 1024 * 1024

export const Reports = Schema.Struct({
  reports: Schema.Array(OfflineReport).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_REPORTS))
}).annotate({ identifier: "OfflineReports" })

export type Reports = typeof Reports.Type

const Stored = Schema.Struct({
  session: SessionId,
  trace: PublicId,
  repeat: RepeatIndex
}).annotate({ identifier: "OfflineReportStored" })

export const RefusalCode = Schema.NonEmptyString.pipe(Schema.brand("OfflineRefusalCode")).annotate({
  identifier: "OfflineRefusalCode"
})

export type RefusalCode = typeof RefusalCode.Type

export const Refused = Schema.Struct({
  session: SessionId,
  code: RefusalCode,
  message: Schema.String,
  limit: Schema.optional(Schema.Int)
}).annotate({ identifier: "OfflineReportRefused" })

export type Refused = typeof Refused.Type

export const Reported = Schema.Struct({
  results: Schema.Array(Schema.Union([Stored, Refused]))
}).annotate({
  identifier: "OfflineReported",
  description: "One result per report, in the order sent: stored, or refused with why."
})

export type Reported = typeof Reported.Type

export class RunNotOpen extends Schema.TaggedError<RunNotOpen>()("OfflineRunNotOpen", {
  run: RunId
}, {
  httpApiStatus: 409,
  description: "The run takes no reports: it isn't an offline run, or it isn't open. The request stored nothing."
}) {}

export class RequestTooLarge extends Schema.TaggedError<RequestTooLarge>()("OfflineRequestTooLarge", {
  limit: Schema.Int
}, {
  httpApiStatus: 413,
  description: "The request's body is larger than the report API takes, `limit` bytes: nothing in it was stored."
}) {}

export class OpenerNotFound extends Schema.TaggedError<OpenerNotFound>()("OfflineRunOpenerNotFound", {
  run: RunId,
  opener: OpenerId
}, { httpApiStatus: 404, description: "The run has no opener by this id: its open answered another." }) {}

export class TasksetIsReplay extends Schema.TaggedError<TasksetIsReplay>()("OfflineTasksetIsReplay", {
  taskset: TasksetAddress
}, {
  httpApiStatus: 409,
  description: "The taskset named is a replay taskset, recorded traces picked by hand, which a suite can't report to."
}) {}

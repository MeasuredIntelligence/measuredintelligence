import { Env, ReplayTurn, Time } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { Actor, ScenarioId, TaskKey, TasksetAddress, TasksetId, TasksetName, WorkloadName } from "../Ids.ts"
import * as Paging from "../Paging.ts"
import * as Retention from "../Trace/Retention.ts"
import * as TraceReading from "../Trace/TraceReading.ts"
import * as TraceRecording from "../Trace/TraceRecording.ts"

export const Member = Schema.Struct({
  ...ReplayTurn.Ref.fields,
  trace: TraceRecording.PublicId,
  taskKey: TaskKey,
  scenario: Schema.optional(ScenarioId).annotateKey({
    description: "The scenario of an offline run its trace recorded, as the run's suite reported it. Absent for a " +
      "production trace."
  })
}).annotate({ identifier: "TasksetMember" })

export type Member = typeof Member.Type

export const ScoringVersion = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(Schema.brand("ScoringVersion"))
  .annotate({ identifier: "ScoringVersion" })

export type ScoringVersion = typeof ScoringVersion.Type

export const Kind = Schema.Literals(["replay", "offline"]).annotate({
  identifier: "TasksetKind",
  description: "What the taskset holds: `replay`, recorded traces picked by hand, which a run replays and scores; " +
    "`offline`, a suite's scenarios, which the suite runs and scores itself and reports to a run"
})

export type Kind = typeof Kind.Type

const Tally = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const Taskset = Schema.Struct({
  lastErasure: Schema.optional(Retention.Change),
  id: TasksetId,
  workload: WorkloadName,
  name: TasksetName,
  kind: Kind,
  size: Tally.annotateKey({
    description: "How many tasks it holds: a replay taskset's branches after any explicit erasures, or an " +
      "offline taskset's scenarios, each one a run of it reported. Read them a page at a time with " +
      "`GET /workloads/:workload/tasksets/:taskset/tasks`."
  }),
  scoringVersion: Schema.optional(ScoringVersion),
  createdBy: Actor,
  createdAt: Time.EpochMillis
}).annotate({ identifier: "Taskset" })

export type Taskset = typeof Taskset.Type

export const Replay = Schema.Struct({
  taskset: Taskset,
  tasks: Schema.Array(Member)
}).annotate({ identifier: "TasksetReplay" })

export type Replay = typeof Replay.Type

export const Scenario = Schema.Struct({
  id: ScenarioId,
  revision: TaskKey,
  createdAt: Time.EpochMillis
}).annotate({ identifier: "TasksetScenario" })

export type Scenario = typeof Scenario.Type

export const TaskCursor = Schema.NonEmptyString.pipe(Schema.brand("TasksetTaskCursor")).annotate({
  identifier: "TasksetTaskCursor"
})

export type TaskCursor = typeof TaskCursor.Type

const MemberPage = Paging.page("TasksetMemberPage", Member, TaskCursor)

const ScenarioPage = Paging.page("TasksetScenarioPage", Scenario, TaskCursor)

export const Tasks = Schema.Union([MemberPage, ScenarioPage]).annotate({ identifier: "TasksetTasks" })

export type Tasks = typeof Tasks.Type

export const CreateInput = Schema.Struct({
  name: TasksetName,
  traces: Schema.NonEmptyArray(TraceReading.Ref)
}).annotate({ identifier: "CreateTaskset" })

export type CreateInput = typeof CreateInput.Type

export const Scoring = Schema.Struct({
  version: ScoringVersion,
  config: Env.EnvConfig
}).annotate({ identifier: "TasksetScoring" })

export type Scoring = typeof Scoring.Type

export const Sort = Schema.Literals(["newest", "name"]).annotate({
  identifier: "TasksetSort",
  description: "The order to list in: `newest` first (the default), or by `name`, each workload's in turn"
})

export type Sort = typeof Sort.Type

export class NotReplay extends Schema.TaggedError<NotReplay>()("TasksetNotReplay", {
  taskset: TasksetAddress
}, { httpApiStatus: 409 }) {}

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("TasksetCursorNotFound", {
  cursor: TaskCursor
}, { httpApiStatus: 404 }) {}

export class ListCursorNotFound extends Schema.TaggedError<ListCursorNotFound>()("TasksetListCursorNotFound", {
  cursor: TasksetId
}, { httpApiStatus: 404 }) {}

export class NotFound extends Schema.TaggedError<NotFound>()("TasksetNotFound", {
  taskset: TasksetAddress
}, { httpApiStatus: 404 }) {}

export class NameTaken extends Schema.TaggedError<NameTaken>()("TasksetNameTaken", {
  taskset: TasksetAddress
}, { httpApiStatus: 409 }) {}

export class NotScored extends Schema.TaggedError<NotScored>()("TasksetNotScored", {
  taskset: TasksetAddress
}, { httpApiStatus: 404 }) {}

export class Superseded extends Schema.TaggedError<Superseded>()("TasksetTaskSuperseded", {
  task: TraceReading.Ref,
  by: TraceReading.Ref
}, { httpApiStatus: 400 }) {}

export class Unscorable extends Schema.TaggedError<Unscorable>()("TasksetTaskUnscorable", {
  task: TraceReading.Ref
}, { httpApiStatus: 400 }) {}

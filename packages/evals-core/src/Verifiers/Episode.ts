import { Schema } from "effect"
import { Error } from "./ModelCall.ts"
import { Trace, TraceTask } from "./Trace.ts"

const Count = Schema.optionalKey(Schema.Int)

const EnvInfo = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.NullOr(Schema.String))
}).annotate({ identifier: "EnvInfo" })

const GroupInfo = Schema.Struct({
  id: Schema.String
}).annotate({ identifier: "GroupInfo" })

const PolicySpan = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int
}).check(Schema.makeFilter((span) => span.end >= span.start || "policy span end must be at least its start"))
  .annotate({ identifier: "PolicySpan" })

const work = <Type extends "train" | "eval">(type: Type) =>
  Schema.Struct({
    type: Schema.Literal(type),
    step: Schema.Int,
    policy: Schema.optionalKey(Schema.NullOr(PolicySpan))
  })

const TrainWorkInfo = work("train").annotate({ identifier: "TrainWorkInfo" })

const EvalWorkInfo = work("eval").annotate({ identifier: "EvalWorkInfo" })

const WorkInfo = Schema.Union([TrainWorkInfo, EvalWorkInfo]).annotate({ identifier: "WorkInfo" })

const TrainRunInfo = Schema.Struct({
  type: Schema.Literal("train"),
  id: Schema.String,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  work: WorkInfo
}).annotate({ identifier: "TrainRunInfo" })

const EvalRunInfo = Schema.Struct({
  type: Schema.Literal("eval"),
  id: Schema.String,
  name: Schema.optionalKey(Schema.NullOr(Schema.String))
}).annotate({ identifier: "EvalRunInfo" })

const RunInfo = Schema.Union([TrainRunInfo, EvalRunInfo]).annotate({ identifier: "RunInfo" })

export const Episode = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  env: Schema.optionalKey(EnvInfo),
  task: TraceTask,
  group: Schema.optionalKey(Schema.NullOr(GroupInfo)),
  run: Schema.optionalKey(Schema.NullOr(RunInfo)),
  ok: Schema.optionalKey(Schema.Boolean),
  is_timeout: Schema.optionalKey(Schema.Boolean),
  errors: Schema.optionalKey(Schema.Array(Error)),
  traces: Schema.optionalKey(Schema.Array(Trace)),
  num_input_tokens: Count,
  num_output_tokens: Count,
  num_total_tokens: Count
}).annotate({ identifier: "Episode" })

export type Episode = typeof Episode.Type

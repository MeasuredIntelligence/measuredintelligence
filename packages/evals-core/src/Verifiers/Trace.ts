import { Schema } from "effect"
import { ScorerName, TraceId } from "../Ids.ts"
import { Tool } from "../internal/verifiersTool.ts"
import { Usage } from "../internal/verifiersUsage.ts"
import { MessageNode } from "./MessageNode.ts"
import { Error, ModelCall, TimeSpan } from "./ModelCall.ts"
import { Sampling } from "./Sampling.ts"
import { TaskData } from "./TaskData.ts"

export const VERSION = 1

const Count = Schema.optionalKey(Schema.Int)

const VersionInfo = Schema.Struct({
  version: Schema.String,
  commit: Schema.optionalKey(Schema.NullOr(Schema.String))
}).annotate({ identifier: "VersionInfo" })

export const TraceTask = Schema.Struct({
  type: Schema.String,
  data: TaskData,
  key: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hash: Schema.optionalKey(Schema.NullOr(Schema.String))
}).annotate({ identifier: "TraceTask" })

export type TraceTask = typeof TraceTask.Type

const PositiveSeconds = Schema.optionalKey(Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))))

const TimeoutConfig = Schema.Struct({
  setup: PositiveSeconds,
  rollout: PositiveSeconds,
  finalize: PositiveSeconds,
  scoring: PositiveSeconds
}).annotate({ identifier: "TimeoutConfig" })

const AgentConfig = Schema.Struct({
  harness: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
  runtime: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  model: Schema.optionalKey(Schema.NullOr(Schema.String)),
  client: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
  sampling: Schema.optionalKey(Schema.NullOr(Sampling)),
  max_turns: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  max_input_tokens: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  max_output_tokens: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  max_total_tokens: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  timeout: Schema.optionalKey(TimeoutConfig),
  retries: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  network_notice: Schema.optionalKey(Schema.Boolean)
}).annotate({ identifier: "AgentConfig" })

const AgentInfo = Schema.Struct({
  config: AgentConfig,
  runtime: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
  name: Schema.optionalKey(Schema.String),
  trainable: Schema.optionalKey(Schema.Boolean)
}).annotate({ identifier: "AgentInfo" })

const InterceptRecord = Schema.Struct({
  handler: Schema.String
}).annotate({ identifier: "InterceptRecord" })

export const Reward = Schema.Struct({
  score: Schema.Finite,
  weight: Schema.optionalKey(Schema.Finite)
}).annotate({ identifier: "Reward" })

export const Rewards = Schema.Record(ScorerName, Schema.NullOr(Reward)).annotate({ identifier: "Rewards" })

export type Rewards = typeof Rewards.Type

export const Metrics = Schema.Record(ScorerName, Schema.NullOr(Schema.Finite)).annotate({ identifier: "Metrics" })

export type Metrics = typeof Metrics.Type

const TimeSplit = Schema.Struct({
  duration: Schema.optionalKey(Schema.Finite)
}).annotate({ identifier: "TimeSplit" })

const AgentSpan = Schema.Struct({
  ...TimeSpan.fields,
  model: Schema.optionalKey(TimeSplit),
  harness: Schema.optionalKey(TimeSplit)
}).annotate({ identifier: "AgentSpan" })

const Timing = Schema.Struct({
  start: Schema.optionalKey(Schema.Finite),
  boot: Schema.optionalKey(TimeSpan),
  setup: Schema.optionalKey(TimeSpan),
  agent: Schema.optionalKey(AgentSpan),
  finalize: Schema.optionalKey(TimeSpan),
  scoring: Schema.optionalKey(TimeSpan)
}).annotate({ identifier: "Timing" })

export const Trace = Schema.Struct({
  version: Schema.optionalKey(Schema.Literal(VERSION)),
  id: Schema.optionalKey(TraceId),
  verifiers: Schema.optionalKey(VersionInfo),
  task: TraceTask,
  agent: AgentInfo,
  tools: Schema.optionalKey(Schema.Array(Tool)),
  nodes: Schema.optionalKey(Schema.Array(MessageNode)),
  calls: Schema.optionalKey(Schema.Array(ModelCall)),
  mm_token_type_id_map: Schema.optionalKey(Schema.Record(Schema.String, Schema.Int)),
  request_rewrites: Schema.optionalKey(Schema.Array(InterceptRecord)),
  response_rewrites: Schema.optionalKey(Schema.Array(InterceptRecord)),
  rewards: Schema.optionalKey(Rewards),
  metrics: Schema.optionalKey(Metrics),
  info: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  root_reply: Schema.optionalKey(Schema.NullOr(Schema.String)),
  extra_usage: Schema.optionalKey(Schema.Array(Usage)),
  is_completed: Schema.optionalKey(Schema.Boolean),
  ok: Schema.optionalKey(Schema.Boolean),
  stop_condition: Schema.optionalKey(Schema.NullOr(Schema.String)),
  is_timeout: Schema.optionalKey(Schema.Boolean),
  errors: Schema.optionalKey(Schema.Array(Error)),
  timing: Schema.optionalKey(Timing),
  num_input_tokens: Count,
  num_output_tokens: Count,
  num_total_tokens: Count
}).annotate({ identifier: "Trace" })

export type Trace = typeof Trace.Type

export const reward = (trace: Trace): number =>
  Object.values(trace.rewards ?? {}).reduce((total, r) => r === null ? total : total + r.score * (r.weight ?? 1), 0)

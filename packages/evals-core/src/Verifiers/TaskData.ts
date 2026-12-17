import { Schema } from "effect"
import { Message } from "../internal/verifiersMessage.ts"

const Seconds = Schema.optionalKey(Schema.NullOr(Schema.Finite))

const TaskTimeout = Schema.Struct({
  setup: Seconds,
  agent: Seconds,
  finalize: Seconds,
  scoring: Seconds
}).annotate({ identifier: "TaskTimeout" })

const TaskResources = Schema.Struct({
  cpu: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  memory: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  gpu: Schema.optionalKey(Schema.NullOr(Schema.String)),
  disk: Schema.optionalKey(Schema.NullOr(Schema.Finite))
}).annotate({ identifier: "TaskResources" })

const Artifact = Schema.Struct({
  source: Schema.String,
  exclude: Schema.optionalKey(Schema.Array(Schema.String)),
  required: Schema.optionalKey(Schema.Boolean)
}).annotate({ identifier: "Artifact" })

const SkillSource = Schema.Union([Schema.String, Schema.Struct({ runtime: Schema.String })]).annotate({
  identifier: "SkillSource"
})

export const TaskData = Schema.StructWithRest(
  Schema.Struct({
    idx: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    name: Schema.optionalKey(Schema.NullOr(Schema.String)),
    description: Schema.optionalKey(Schema.NullOr(Schema.String)),
    prompt: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Array(Message)]))),
    system_prompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    image: Schema.optionalKey(Schema.NullOr(Schema.String)),
    workdir: Schema.optionalKey(Schema.NullOr(Schema.String)),
    agent_user: Schema.optionalKey(Schema.NullOr(Schema.String)),
    skills: Schema.optionalKey(Schema.Array(SkillSource)),
    network_allow: Schema.optionalKey(Schema.Array(Schema.String)),
    network_block: Schema.optionalKey(Schema.Array(Schema.String)),
    artifacts: Schema.optionalKey(Schema.Array(Artifact)),
    artifact_max_bytes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    timeout: Schema.optionalKey(TaskTimeout),
    resources: Schema.optionalKey(TaskResources)
  }),
  [Schema.Record(Schema.String, Schema.Json)]
).annotate({ identifier: "TaskData" })

export type TaskData = typeof TaskData.Type

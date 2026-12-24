import { Ids as EvalsIds } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import { ResourceName, WorkloadPath } from "./workloadPath.ts"

export * from "./callerIds.ts"

export const MODEL_MAX_LENGTH = EvalsIds.MODEL_MAX_LENGTH

export const ModelName = EvalsIds.ModelName

export type ModelName = EvalsIds.ModelName

export const ModelId = EvalsIds.ModelId

export type ModelId = EvalsIds.ModelId

export const GENERATION_ID_MAX_LENGTH = EvalsIds.GENERATION_ID_MAX_LENGTH

export const GenerationId = EvalsIds.GenerationId

export type GenerationId = EvalsIds.GenerationId

export const TraceId = EvalsIds.TraceId

export type TraceId = EvalsIds.TraceId

export const NodeId = EvalsIds.NodeId

export type NodeId = EvalsIds.NodeId

export const ScorerName = EvalsIds.ScorerName

export type ScorerName = EvalsIds.ScorerName

export const Hex128 = EvalsIds.Hex128

export const MessageHash = EvalsIds.MessageHash

export type MessageHash = EvalsIds.MessageHash

export const ToolsHash = EvalsIds.ToolsHash

export type ToolsHash = EvalsIds.ToolsHash

export const TaskKey = EvalsIds.TaskKey

export type TaskKey = EvalsIds.TaskKey

export const WORKLOAD_ID_MAX_LENGTH = EvalsIds.WORKLOAD_ID_MAX_LENGTH

export const WorkloadId = EvalsIds.WorkloadId

export type WorkloadId = EvalsIds.WorkloadId

export const WORKLOAD_NAME_MAX_LENGTH = EvalsIds.NAME_MAX_LENGTH

export const WorkloadName = ResourceName.pipe(Schema.brand("WorkloadName")).annotate({ identifier: "WorkloadName" })

export type WorkloadName = typeof WorkloadName.Type

export const SessionId = EvalsIds.SessionId

export type SessionId = EvalsIds.SessionId

export const TasksetName = ResourceName.pipe(Schema.brand("TasksetName")).annotate({ identifier: "TasksetName" })

export type TasksetName = typeof TasksetName.Type

export const TasksetAddress = WorkloadPath.pipe(
  Schema.decodeTo(
    Schema.Struct({ workload: WorkloadName, taskset: TasksetName }).pipe(
      Schema.encodeKeys({ taskset: "name" })
    )
  )
).annotate({ identifier: "TasksetAddress" })

export type TasksetAddress = typeof TasksetAddress.Type

export const ScenarioId = EvalsIds.ScenarioId

export type ScenarioId = EvalsIds.ScenarioId

export const RepeatIndex = EvalsIds.RepeatIndex

export type RepeatIndex = EvalsIds.RepeatIndex

export const PublicId = EvalsIds.PublicId

export type PublicId = EvalsIds.PublicId

export const RunId = EvalsIds.RunId

export type RunId = EvalsIds.RunId

export const JudgeCallId = EvalsIds.JudgeCallId

export type JudgeCallId = EvalsIds.JudgeCallId

export const PromptVersion = EvalsIds.PromptVersion

export type PromptVersion = EvalsIds.PromptVersion

export const Bytes = EvalsIds.Bytes

export type Bytes = EvalsIds.Bytes

import { Schema } from "effect"

export const MODEL_MAX_LENGTH = 256

export const ModelName = Schema.NonEmptyString.check(Schema.isMaxLength(MODEL_MAX_LENGTH)).annotate({
  identifier: "ModelName"
})

export type ModelName = typeof ModelName.Type

export const ModelId = ModelName.pipe(Schema.brand("ModelId")).annotate({ identifier: "ModelId" })

export type ModelId = typeof ModelId.Type

export const GENERATION_ID_MAX_LENGTH = 128

export const GenerationId = Schema.NonEmptyString.check(Schema.isMaxLength(GENERATION_ID_MAX_LENGTH)).pipe(
  Schema.brand("GenerationId")
).annotate({ identifier: "GenerationId" })

export type GenerationId = typeof GenerationId.Type

export const CallId = Schema.NonEmptyString.pipe(Schema.brand("CallId")).annotate({ identifier: "CallId" })

export type CallId = typeof CallId.Type

export const TraceId = Schema.NonEmptyString.pipe(Schema.brand("TraceId")).annotate({ identifier: "TraceId" })

export type TraceId = typeof TraceId.Type

export const NodeId = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("NodeId")).annotate({
  identifier: "NodeId"
})

export type NodeId = typeof NodeId.Type

export const ScorerName = Schema.NonEmptyString.pipe(Schema.brand("ScorerName")).annotate({ identifier: "ScorerName" })

export type ScorerName = typeof ScorerName.Type

export const Hex128 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/))

export const MessageHash = Hex128.pipe(Schema.brand("MessageHash")).annotate({ identifier: "MessageHash" })

export type MessageHash = typeof MessageHash.Type

export const ToolsHash = Hex128.pipe(Schema.brand("ToolsHash")).annotate({ identifier: "ToolsHash" })

export type ToolsHash = typeof ToolsHash.Type

export const TaskKey = Hex128.pipe(Schema.brand("TaskKey")).annotate({ identifier: "TaskKey" })

export type TaskKey = typeof TaskKey.Type

export const CompletionPointKey = Hex128.pipe(Schema.brand("CompletionPointKey")).annotate({
  identifier: "CompletionPointKey"
})

export type CompletionPointKey = typeof CompletionPointKey.Type

export const WORKLOAD_ID_MAX_LENGTH = 128

export const WorkloadId = Schema.NonEmptyString.check(Schema.isMaxLength(WORKLOAD_ID_MAX_LENGTH)).pipe(
  Schema.brand("WorkloadId")
).annotate({
  identifier: "WorkloadId"
})

export type WorkloadId = typeof WorkloadId.Type

export const NAME_MAX_LENGTH = 63

export const NAME_PATTERN = new RegExp(`^[a-z0-9][a-z0-9._-]{0,${NAME_MAX_LENGTH - 1}}$`)

export const SessionId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{8,128}$/)).pipe(
  Schema.brand("SessionId")
).annotate({ identifier: "SessionId" })

export type SessionId = typeof SessionId.Type

export const ScenarioId = Schema.NonEmptyString.check(Schema.isMaxLength(512)).pipe(Schema.brand("ScenarioId"))
  .annotate({ identifier: "ScenarioId" })

export type ScenarioId = typeof ScenarioId.Type

export const RepeatIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("RepeatIndex"))
  .annotate({ identifier: "RepeatIndex" })

export type RepeatIndex = typeof RepeatIndex.Type

export const PublicId = Schema.String.check(Schema.isPattern(/^tr_[0-9a-f]{16}$/)).pipe(
  Schema.brand("TracePublicId")
).annotate({ identifier: "TracePublicId" })

export type PublicId = typeof PublicId.Type

export const RunId = Schema.String.check(Schema.isUUID(4)).pipe(Schema.brand("RunId")).annotate({ identifier: "RunId" })

export type RunId = typeof RunId.Type

export const JudgeCallId = Schema.String.check(Schema.isUUID(4)).pipe(Schema.brand("JudgeCallId")).annotate({
  identifier: "JudgeCallId"
})

export type JudgeCallId = typeof JudgeCallId.Type

export const PromptVersion = Hex128.pipe(Schema.brand("PromptVersion")).annotate({ identifier: "PromptVersion" })

export type PromptVersion = typeof PromptVersion.Type

export const Bytes = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("Bytes")).annotate({
  identifier: "Bytes"
})

export type Bytes = typeof Bytes.Type

export const EndUserId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._:@+-]{1,128}$/)).pipe(
  Schema.brand("EndUserId")
).annotate({
  identifier: "EndUserId",
  description: "1 to 128 letters, digits, and `. _ : @ + -`: the customer's own id for the person served."
})

export type EndUserId = typeof EndUserId.Type

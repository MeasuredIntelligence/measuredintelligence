import { Ids as EvalsIds } from "@measuredintelligence/evals-core/schemas"
import { Match, Schema, SchemaTransformation } from "effect"
import { ApiKeyId } from "./internal/callerIds.ts"
import { ModelName, WorkloadName } from "./internal/reportIds.ts"
import { ResourceName, WorkloadPath } from "./internal/workloadPath.ts"

export * from "./internal/reportIds.ts"

export const UserName = Schema.String.pipe(Schema.brand("UserName")).annotate({ identifier: "UserName" })

export type UserName = typeof UserName.Type

export const Email = Schema.NonEmptyString.pipe(Schema.brand("Email")).annotate({ identifier: "Email" })

export type Email = typeof Email.Type

export const TypedEmail = Email.check(
  Schema.isPattern(
    /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/
  )
).annotate({ identifier: "TypedEmail" })

export const UserId = Schema.NonEmptyString.pipe(Schema.brand("UserId")).annotate({ identifier: "UserId" })

export type UserId = typeof UserId.Type

export const MemberId = Schema.NonEmptyString.pipe(Schema.brand("MemberId")).annotate({ identifier: "MemberId" })

export type MemberId = typeof MemberId.Type

export const InvitationId = Schema.NonEmptyString.pipe(Schema.brand("InvitationId")).annotate({
  identifier: "InvitationId"
})

export type InvitationId = typeof InvitationId.Type

export const InviteLinkId = Schema.NonEmptyString.pipe(Schema.brand("InviteLinkId")).annotate({
  identifier: "InviteLinkId"
})

export type InviteLinkId = typeof InviteLinkId.Type

export const ClientIp = Schema.NonEmptyString.pipe(Schema.brand("ClientIp")).annotate({ identifier: "ClientIp" })

export type ClientIp = typeof ClientIp.Type

export const UserActor = Schema.TaggedStruct("User", { id: UserId }).annotate({ identifier: "UserActor" })

export type UserActor = typeof UserActor.Type

export const ApiKeyActor = Schema.TaggedStruct("ApiKey", { id: ApiKeyId }).annotate({ identifier: "ApiKeyActor" })

export const OperatorPersonId = Schema.NonEmptyString.pipe(Schema.brand("OperatorPersonId")).annotate({
  identifier: "OperatorPersonId"
})

export type OperatorPersonId = typeof OperatorPersonId.Type

export const OperatorName = Schema.NonEmptyString.pipe(Schema.brand("OperatorName")).annotate({
  identifier: "OperatorName"
})

export type OperatorName = typeof OperatorName.Type

export const OperatorBy = Schema.Struct({ id: OperatorPersonId, name: Schema.optional(OperatorName) }).annotate({
  identifier: "OperatorBy"
})

export type OperatorBy = typeof OperatorBy.Type

export const OperatorActor = Schema.TaggedStruct("Operator", { by: Schema.optional(OperatorBy) }).annotate({
  identifier: "OperatorActor"
})

export const Actor = Schema.Union([UserActor, ApiKeyActor, OperatorActor]).annotate({ identifier: "Actor" })

export type Actor = typeof Actor.Type

export const seenByOrg = (actor: Actor): Actor =>
  Match.valueTags(actor, {
    User: () => actor,
    ApiKey: () => actor,
    Operator: () => OperatorActor.make({})
  })

export const UpstreamId = Schema.NonEmptyString.pipe(Schema.brand("UpstreamId")).annotate({
  identifier: "UpstreamId"
})

export type UpstreamId = typeof UpstreamId.Type

export const UpstreamModelId = ModelName.pipe(Schema.brand("UpstreamModelId")).annotate({
  identifier: "UpstreamModelId"
})

export type UpstreamModelId = typeof UpstreamModelId.Type

export const WorkloadTitle = Schema.String.annotate({
  description: "A readable name for people, beside the workload's name: up to 100 characters on one line, with " +
    "spaces around it dropped. Nothing addresses a workload by it, so two workloads may share one."
}).pipe(
  Schema.decodeTo(
    Schema.Trimmed.check(
      Schema.isNonEmpty(),
      Schema.isMaxLength(100),
      Schema.isPattern(/^\P{Cc}*$/u, { message: "a title is one line, with no control characters" })
    ).pipe(Schema.brand("WorkloadTitle")),
    SchemaTransformation.trim()
  )
).annotate({ identifier: "WorkloadTitle" })

export type WorkloadTitle = typeof WorkloadTitle.Type

export const EndUserId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._:@+-]{1,128}$/)).pipe(
  Schema.brand("EndUserId")
).annotate({
  identifier: "EndUserId",
  description: "1 to 128 letters, digits, and `. _ : @ + -`: the customer's own id for the person served."
})

export type EndUserId = typeof EndUserId.Type

export const CallIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand("CallIndex")).annotate({
  identifier: "CallIndex"
})

export type CallIndex = typeof CallIndex.Type

export const TasksetId = Schema.NonEmptyString.pipe(Schema.brand("TasksetId")).annotate({ identifier: "TasksetId" })

export type TasksetId = typeof TasksetId.Type

export const PROMPT_ID_PATTERN = "pr_[0-9a-f]{16}"

export const PromptId = Schema.String.check(Schema.isPattern(new RegExp(`^${PROMPT_ID_PATTERN}$`))).pipe(
  Schema.brand("PromptId")
)
  .annotate({ identifier: "PromptId" })

export type PromptId = typeof PromptId.Type

export const AnnotationId = Schema.NonEmptyString.pipe(Schema.brand("AnnotationId")).annotate({
  identifier: "AnnotationId"
})

export type AnnotationId = typeof AnnotationId.Type

export const BodyHash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)).pipe(Schema.brand("BodyHash"))
  .annotate({ identifier: "BodyHash" })

export type BodyHash = typeof BodyHash.Type

export const CompletionPointKey = EvalsIds.CompletionPointKey

export type CompletionPointKey = EvalsIds.CompletionPointKey

export const DatasetName = ResourceName.pipe(Schema.brand("DatasetName")).annotate({ identifier: "DatasetName" })

export type DatasetName = typeof DatasetName.Type

export const DatasetAddress = WorkloadPath.pipe(
  Schema.decodeTo(
    Schema.Struct({ workload: WorkloadName, dataset: DatasetName }).pipe(
      Schema.encodeKeys({ dataset: "name" })
    )
  )
).annotate({ identifier: "DatasetAddress" })

export type DatasetAddress = typeof DatasetAddress.Type

const MAX_INT32 = 2_147_483_647

export const DatasetVersion = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(MAX_INT32))
  .pipe(Schema.brand("DatasetVersion"))
  .annotate({ identifier: "DatasetVersion" })

export type DatasetVersion = typeof DatasetVersion.Type

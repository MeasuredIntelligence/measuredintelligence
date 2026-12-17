import { Time, Wire } from "@measuredintelligence/evals-core/schemas"
import { Match, Result, Schema, Struct } from "effect"
import { Actor, ModelId, OrgId, WorkloadId, WorkloadName, WorkloadTitle } from "../Ids.ts"
import * as Labels from "../Label/Labels.ts"
import * as Paging from "../Paging.ts"

export const Pool = Schema.Struct({
  models: Schema.Array(ModelId),
  primary: ModelId,
  baseline: ModelId
}).check(Schema.makeFilter((pool) => {
  const issues: Array<Schema.FilterIssue> = []

  if (new Set(pool.models).size !== pool.models.length) {
    issues.push({ path: ["models"], issue: "the pool is a set: each model at most once" })
  }

  if (!pool.models.includes(pool.primary)) issues.push({ path: ["primary"], issue: "the primary must be in the pool" })

  if (!pool.models.includes(pool.baseline)) {
    issues.push({ path: ["baseline"], issue: "the baseline must be in the pool" })
  }

  return issues
})).annotate({ identifier: "WorkloadPool" })

export type Pool = typeof Pool.Type

export const Workload = Schema.Struct({
  id: WorkloadId,
  org: OrgId,
  name: WorkloadName,
  pool: Pool,
  title: Schema.optional(WorkloadTitle),
  labels: Labels.Labels
}).annotate({ identifier: "Workload" })

export type Workload = typeof Workload.Type

export const CreateInput = Schema.Struct({
  name: WorkloadName,
  model: ModelId,
  title: Schema.optional(WorkloadTitle),
  labels: Schema.optional(Labels.Labels)
}).annotate({ identifier: "CreateWorkload" })

export type CreateInput = typeof CreateInput.Type

/**
 * Optional keys rather than `Schema.optional`, whose JSON form reads `null` as a missing key: here `null` is a value
 * (`title`) or a mistake (`labels`), never "keep it".
 * https://github.com/Effect-TS/effect/blob/effect%404.1.4/packages/effect/src/Schema.ts#L18237-L18239
 */
export const UpdateInput = Schema.Struct({
  title: Schema.optionalKey(Schema.NullOr(WorkloadTitle)),
  labels: Schema.optionalKey(Labels.Labels)
}).annotate({ identifier: "WorkloadUpdate" })

export type UpdateInput = typeof UpdateInput.Type

export const Filter = Schema.Struct({
  label: Schema.optional(Labels.Filters)
}).annotate({ identifier: "WorkloadFilter" })

export type Filter = typeof Filter.Type

export const AddToPool = Schema.TaggedStruct("AddToPool", { model: ModelId }).annotate({ identifier: "AddToPool" })

export type AddToPool = typeof AddToPool.Type

export const RemoveFromPool = Schema.TaggedStruct("RemoveFromPool", { model: ModelId }).annotate({
  identifier: "RemoveFromPool"
})

export const SetPrimary = Schema.TaggedStruct("SetPrimary", { model: ModelId }).annotate({ identifier: "SetPrimary" })

export const SetPrimaryInput = SetPrimary.mapFields(Struct.omit(["_tag"])).annotate({ identifier: "SetPrimaryInput" })

export const Change = Schema.Union([AddToPool, RemoveFromPool, SetPrimary]).annotate({ identifier: "Change" })

export type Change = typeof Change.Type

export const Created = Schema.TaggedStruct("Created", { model: ModelId }).annotate({ identifier: "WorkloadCreated" })

export const ChangeId = Schema.NonEmptyString.pipe(Schema.brand("ChangeId")).annotate({ identifier: "ChangeId" })

export type ChangeId = typeof ChangeId.Type

export const ChangeRecord = Schema.Struct({
  id: ChangeId,
  workload: WorkloadId,
  change: Schema.Union([Change, Created]),
  actor: Actor,
  at: Time.EpochMillis,
  before: Schema.optional(Pool),
  after: Pool
}).annotate({ identifier: "ChangeRecord" })

export type ChangeRecord = typeof ChangeRecord.Type

export class ChangeRejected extends Schema.TaggedError<ChangeRejected>()("ChangeRejected", {
  reason: Schema.Literals(["AlreadyInPool", "NotInPool", "InUse", "AlreadyPrimary"]),
  model: ModelId
}, { httpApiStatus: 409 }) {}

export class NameTaken extends Schema.TaggedError<NameTaken>()("WorkloadNameTaken", {
  name: WorkloadName
}, { httpApiStatus: 409 }) {}

export { WorkloadNotFound as NotFound } from "../Errors.ts"

export const applyChange = (pool: Pool, change: Change): Result.Result<Pool, ChangeRejected> =>
  Match.valueTags(change, {
    AddToPool: ({ model }) =>
      pool.models.includes(model)
        ? Result.fail(new ChangeRejected({ reason: "AlreadyInPool", model }))
        : Result.succeed({ ...pool, models: [...pool.models, model] }),
    RemoveFromPool: ({ model }) => {
      if (!pool.models.includes(model)) return Result.fail(new ChangeRejected({ reason: "NotInPool", model }))

      if (model === pool.primary || model === pool.baseline) {
        return Result.fail(new ChangeRejected({ reason: "InUse", model }))
      }

      return Result.succeed({ ...pool, models: pool.models.filter((member) => member !== model) })
    },
    SetPrimary: ({ model }) => {
      if (!pool.models.includes(model)) return Result.fail(new ChangeRejected({ reason: "NotInPool", model }))

      if (model === pool.primary) return Result.fail(new ChangeRejected({ reason: "AlreadyPrimary", model }))

      return Result.succeed({ ...pool, primary: model, baseline: model })
    }
  })

export const movesRoute = (before: Pool, after: Pool): boolean =>
  before.primary !== after.primary || before.baseline !== after.baseline

export const make = (org: OrgId, input: CreateInput, id: WorkloadId): Workload =>
  Wire.compact({
    id,
    org,
    name: input.name,
    pool: { models: [input.model], primary: input.model, baseline: input.model },
    title: input.title,
    labels: input.labels ?? {}
  })

export const Page = Paging.page("WorkloadPage", Workload, WorkloadName)

export type Page = typeof Page.Type

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("WorkloadCursorNotFound", {
  cursor: WorkloadName
}, { httpApiStatus: 404 }) {}

export const ChangePage = Paging.page("ChangeRecordPage", ChangeRecord, ChangeId)

export type ChangePage = typeof ChangePage.Type

export class ChangeCursorNotFound extends Schema.TaggedError<ChangeCursorNotFound>()("ChangeCursorNotFound", {
  cursor: ChangeId
}, { httpApiStatus: 404 }) {}

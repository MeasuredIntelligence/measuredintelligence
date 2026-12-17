import { Time, Wire } from "@measuredintelligence/evals-core/schemas"
import { Array as Arr, Match, Option, Result, Schema } from "effect"
import { Actor, ModelId } from "../Ids.ts"
import * as Model from "./Model.ts"

export const Availability = Schema.Literals(["active", "withdrawn"]).annotate({
  identifier: "CodingAgentModelAvailability"
})

export type Availability = typeof Availability.Type

export const Selection = Schema.Struct({
  primary: Schema.optional(ModelId),
  fast: Schema.optional(ModelId)
}).annotate({ identifier: "CodingAgentModels" })

export type Selection = typeof Selection.Type

export const Changed = Schema.Struct({
  actor: Actor,
  at: Time.EpochMillis,
  before: Selection,
  after: Selection
}).annotate({ identifier: "CodingAgentModelsChanged" })

export type Changed = typeof Changed.Type

export const Shown = Schema.Struct({
  models: Selection,
  last: Schema.optional(Changed)
}).annotate({ identifier: "CodingAgentModelsShown" })

export type Shown = typeof Shown.Type

export const Offered = Schema.Struct({
  primary: Schema.optional(Model.Offered),
  fast: Schema.optional(Model.Offered)
}).annotate({ identifier: "CodingAgentModelsOffered" })

export type Offered = typeof Offered.Type

export class Invalid extends Schema.TaggedError<Invalid>()("CodingAgentModelsInvalid", {
  model: Schema.optional(ModelId),
  reason: Schema.Literals(["UnknownModel", "Withdrawn", "PrimaryRequired"])
}, { httpApiStatus: 400 }) {
  override get message() {
    const why: Record<Invalid["reason"], string> = {
      UnknownModel: "is no model in the catalog",
      Withdrawn: "has no active upstream supply",
      PrimaryRequired: "a primary model is required when setting a fast model"
    }

    return this.model === undefined ? why[this.reason] : `${this.model} ${why[this.reason]}`
  }
}

export const idsOf = (selection: Selection): ReadonlyArray<ModelId> =>
  Arr.dedupe([
    ...Option.toArray(Option.fromUndefinedOr(selection.primary)),
    ...Option.toArray(Option.fromUndefinedOr(selection.fast))
  ])

const checkModel = (
  model: ModelId,
  inspected: ReadonlyMap<ModelId, Availability>
): Result.Result<ModelId, Invalid> =>
  Option.match(Option.fromUndefinedOr(inspected.get(model)), {
    onNone: () => Result.fail(new Invalid({ model, reason: "UnknownModel" })),
    onSome: (availability) =>
      Match.value(availability).pipe(
        Match.when("active", () => Result.succeed(model)),
        Match.when("withdrawn", () => Result.fail(new Invalid({ model, reason: "Withdrawn" }))),
        Match.exhaustive
      )
  })

export const check = (
  selection: Selection,
  inspected: ReadonlyMap<ModelId, Availability>
): Result.Result<Selection, Invalid> => {
  const primary = Option.fromUndefinedOr(selection.primary)
  const fast = Option.fromUndefinedOr(selection.fast)

  if (Option.isSome(fast) && Option.isNone(primary)) {
    return Result.fail(new Invalid({ reason: "PrimaryRequired" }))
  }

  const invalid = [...Option.toArray(primary), ...Option.toArray(fast)].flatMap((model) =>
    Result.match(checkModel(model, inspected), { onSuccess: () => [], onFailure: (error) => [error] })
  )

  return Arr.match(invalid, {
    onEmpty: () => Result.succeed(Wire.compact<Selection>({ primary: selection.primary, fast: selection.fast })),
    onNonEmpty: ([first]) => Result.fail(first)
  })
}

export const lines = (selection: Selection): ReadonlyArray<string> => {
  const entries = [
    ...Option.toArray(Option.map(Option.fromUndefinedOr(selection.primary), (id) => `Primary: ${id}`)),
    ...Option.toArray(Option.map(Option.fromUndefinedOr(selection.fast), (id) => `Fast: ${id}`))
  ]

  return Arr.match(entries, { onEmpty: () => ["(none)"], onNonEmpty: (present) => present })
}

const pick = (offered: ReadonlyArray<Model.Offered>, id: Option.Option<ModelId>): Option.Option<Model.Offered> =>
  Option.flatMap(id, (wanted) => Arr.findFirst(offered, ({ model }) => model.id === wanted))

export const shownFrom = (offered: ReadonlyArray<Model.Offered>, selection: Selection): Offered =>
  Wire.compact<Offered>({
    primary: Option.getOrUndefined(pick(offered, Option.fromUndefinedOr(selection.primary))),
    fast: Option.getOrUndefined(pick(offered, Option.fromUndefinedOr(selection.fast)))
  })

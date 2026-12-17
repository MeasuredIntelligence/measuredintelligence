import { Time } from "@measuredintelligence/evals-core/schemas"
import { Array as Arr, Option, Result, Schema } from "effect"
import { Actor, ModelId } from "../Ids.ts"
import * as Model from "./Model.ts"

export const List = Schema.Struct({
  models: Schema.Array(ModelId)
}).annotate({ identifier: "RecommendedModels" })

export type List = typeof List.Type

export const Changed = Schema.Struct({
  actor: Actor,
  at: Time.EpochMillis,
  before: List,
  after: List
}).annotate({ identifier: "RecommendedModelsChanged" })

export type Changed = typeof Changed.Type

export const Shown = Schema.Struct({
  list: List,
  last: Schema.optional(Changed)
}).annotate({ identifier: "RecommendedModelsShown" })

export type Shown = typeof Shown.Type

export class Invalid extends Schema.TaggedError<Invalid>()("RecommendedModelsInvalid", {
  model: ModelId,
  reason: Schema.Literals(["UnknownModel", "Repeated"])
}, { httpApiStatus: 400 }) {
  override get message() {
    const why = {
      UnknownModel: "is no model in the catalog",
      Repeated: "is listed twice"
    }[this.reason]

    return `${this.model} ${why}`
  }
}

export const check = (list: List, known: ReadonlyArray<ModelId>): Result.Result<List, Invalid> => {
  const invalid = list.models.flatMap((model, at) => {
    if (!known.includes(model)) return [new Invalid({ model, reason: "UnknownModel" })]

    return list.models.slice(0, at).includes(model) ? [new Invalid({ model, reason: "Repeated" })] : []
  })

  return Arr.match(invalid, { onEmpty: () => Result.succeed(list), onNonEmpty: ([first]) => Result.fail(first) })
}

export const lines = (list: List): ReadonlyArray<string> =>
  Arr.match(list.models, {
    onEmpty: () => ["(none)"],
    onNonEmpty: (models) => models.map((model, at) => `${at + 1}. ${model}`)
  })

export const shownFrom = (offered: ReadonlyArray<Model.Offered>, list: List): ReadonlyArray<Model.Offered> =>
  list.models.flatMap((id) => Option.toArray(Arr.findFirst(offered, ({ model }) => model.id === id)))

export const Page = Schema.Struct({
  items: Schema.Array(Model.Offered)
}).annotate({ identifier: "RecommendedModelPage" })

export type Page = typeof Page.Type

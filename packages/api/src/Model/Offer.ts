import { Wire } from "@measuredintelligence/evals-core/schemas"
import { type Option, Result, Schema } from "effect"
import { ModelId } from "../Ids.ts"
import type * as Capture from "../Org/Capture.ts"
import * as Paging from "../Paging.ts"
import * as Model from "./Model.ts"

export const listedFor = (
  offered: ReadonlyArray<Model.Offered>,
  inference: Capture.Inference
): ReadonlyArray<Model.Offered> =>
  inference === "any" ? offered : offered.filter(({ zeroRetention }) => zeroRetention.length > 0)

export const Page = Paging.page("ModelPage", Model.Offered, ModelId)

export type Page = typeof Page.Type

export const Query = Schema.Struct({
  family: Schema.optional(Model.Family).annotateKey({
    description: "Only this family's models: their author, the part of the id before its first `/`."
  }),
  zeroRetention: Schema.optional(Wire.BooleanText).annotateKey({
    description: "`true`: only the models that may serve a workload that uses zero-retention inference (those with a " +
      "`zeroRetention` upstream)."
  }),
  callable: Schema.optional(Wire.BooleanText).annotateKey({
    description: "`true`: only the models the org can call now, under its data handling: with zero-retention " +
      "inference, those with a `zeroRetention` upstream."
  })
}).annotate({ identifier: "ModelQuery" })

export type Query = typeof Query.Type

export class CursorNotFound extends Schema.TaggedError<CursorNotFound>()("ModelCursorNotFound", {
  cursor: ModelId
}, { httpApiStatus: 404 }) {}

const PAGE_SIZE = 100

export const pageOf = (
  offered: ReadonlyArray<Model.Offered>,
  query: Query,
  cursor: Option.Option<ModelId>
): Result.Result<Page, CursorNotFound> =>
  Paging.slice(
    listedFor(offered, query.zeroRetention === true ? "zero_retention" : "any").filter(({ model }) =>
      query.family === undefined || model.family === query.family
    ),
    ({ model }) => model.id,
    cursor,
    PAGE_SIZE
  ).pipe(Result.mapError((missing) => new CursorNotFound({ cursor: missing })))

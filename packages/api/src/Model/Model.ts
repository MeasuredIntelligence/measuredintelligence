import { Schema } from "effect"
import * as Pricing from "../Billing/Pricing.ts"
import { ModelId, UpstreamId } from "../Ids.ts"
import { Transformation } from "./Transformation.ts"

export const Family = Schema.NonEmptyString.pipe(Schema.brand("ModelFamily")).annotate({ identifier: "ModelFamily" })

export type Family = typeof Family.Type

export const familyOf = (id: ModelId): Family => {
  const slash = id.indexOf("/")
  const author = slash === -1 ? "" : id.slice(0, slash).replace(/^~/, "")

  return Family.make(author === "" ? id : author)
}

export const Model = Schema.Struct({
  id: ModelId,
  family: Family,
  transformations: Schema.Array(Transformation),
  parent: Schema.optional(ModelId),
  provenance: Schema.optional(Schema.Json)
}).annotate({ identifier: "Model" })

export type Model = typeof Model.Type

export const Offered = Schema.Struct({
  model: Model,
  price: Pricing.Price,
  zeroRetention: Schema.Array(UpstreamId).annotateKey({
    description: "The upstreams that keep nothing of a call and can serve the org's calls of the model now, most " +
      "preferred first. Empty when there are none, so an org that uses zero-retention inference can't call the model."
  })
}).annotate({ identifier: "ModelOffered" })

export type Offered = typeof Offered.Type

export class NotFound extends Schema.TaggedError<NotFound>()("ModelNotFound", {
  model: ModelId
}, { httpApiStatus: 404 }) {}

export class NotOffered extends Schema.TaggedError<NotOffered>()("ModelNotOffered", {
  model: ModelId,
  upstream: UpstreamId,
  reason: Schema.Literals(["Withdrawn", "KeyRequired", "NotRouted"])
}, { httpApiStatus: 409 }) {}

export const ReservedId = Schema.Literals(["production"]).annotate({ identifier: "ReservedModelId" })

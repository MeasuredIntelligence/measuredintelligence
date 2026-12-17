import { Schema } from "effect"
import { UpstreamId } from "../Ids.ts"

export class KeyRequired extends Schema.TaggedError<KeyRequired>()("InferenceKeyRequired", {
  upstream: UpstreamId
}) {}

export class OutOfCredit extends Schema.TaggedError<OutOfCredit>()("InferenceOutOfCredit", {}) {}

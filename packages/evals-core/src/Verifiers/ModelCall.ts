import { Schema } from "effect"
import { NodeId } from "../Ids.ts"
import { Usage } from "../internal/verifiersUsage.ts"
import { FinishReason } from "./Response.ts"
import { Sampling } from "./Sampling.ts"

export const TimeSpan = Schema.Struct({
  start: Schema.optionalKey(Schema.Finite),
  end: Schema.optionalKey(Schema.Finite)
}).annotate({ identifier: "TimeSpan" })

export type TimeSpan = typeof TimeSpan.Type

export const Error = Schema.Struct({
  type: Schema.String,
  message: Schema.String,
  status_code: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  traceback: Schema.optionalKey(Schema.NullOr(Schema.String))
}).annotate({ identifier: "VerifiersError" })

export type Error = typeof Error.Type

const PolicyEvent = Schema.Struct({
  code: Schema.String,
  paths: Schema.Array(Schema.String)
}).annotate({ identifier: "PolicyEvent" })

const ACPInfo = Schema.Struct({
  request_id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._:-]{1,128}$/))
}).annotate({ identifier: "ACPInfo" })

export const ModelCall = Schema.Struct({
  node: Schema.optionalKey(Schema.NullOr(NodeId)),
  model: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sampling: Schema.optionalKey(Schema.NullOr(Sampling)),
  endpoint: Schema.optionalKey(Schema.NullOr(Schema.String)),
  finish_reason: Schema.optionalKey(Schema.NullOr(FinishReason)),
  usage: Schema.optionalKey(Schema.NullOr(Usage)),
  time: Schema.optionalKey(TimeSpan),
  error: Schema.optionalKey(Schema.NullOr(Error)),
  policy: Schema.optionalKey(Schema.NullOr(PolicyEvent)),
  acp: Schema.optionalKey(Schema.NullOr(ACPInfo))
}).annotate({ identifier: "ModelCall" })

export type ModelCall = typeof ModelCall.Type

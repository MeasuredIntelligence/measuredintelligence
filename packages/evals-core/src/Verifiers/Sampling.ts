import { Schema } from "effect"

export const Sampling = Schema.StructWithRest(
  Schema.Struct({
    temperature: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
    top_p: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
    reasoning_effort: Schema.optionalKey(Schema.NullOr(Schema.String)),
    max_tokens: Schema.optionalKey(Schema.NullOr(Schema.Int))
  }),
  [Schema.Record(Schema.String, Schema.Json)]
).annotate({ identifier: "Sampling" })

export type Sampling = typeof Sampling.Type

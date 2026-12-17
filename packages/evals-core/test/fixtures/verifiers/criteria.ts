import { Schema } from "effect"
import json from "./criteria.json" with { type: "json" }

const Criteria = Schema.Struct({
  valid: Schema.Array(Schema.Struct({ name: Schema.String, criterion: Schema.Json, dumped: Schema.Json })),
  invalid: Schema.Array(Schema.Struct({ name: Schema.String, criterion: Schema.Json })),
  lax: Schema.Array(Schema.Struct({ name: Schema.String, criterion: Schema.Json, dumped: Schema.NullOr(Schema.Json) })),
  scores: Schema.Array(Schema.Struct({
    choices: Schema.Array(Schema.String),
    scores: Schema.Record(Schema.String, Schema.Finite)
  }))
})

export const criteria = Schema.decodeUnknownSync(Criteria)(json)

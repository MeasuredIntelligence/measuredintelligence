import { Schema } from "effect"
import json from "./build_messages.json" with { type: "json" }

const BuildMessages = Schema.Struct({
  cases: Schema.Array(Schema.Struct({
    name: Schema.String,
    template: Schema.String,
    fields: Schema.Record(Schema.String, Schema.String),
    messages: Schema.String
  }))
})

export const buildMessages = Schema.decodeSync(BuildMessages)(json)

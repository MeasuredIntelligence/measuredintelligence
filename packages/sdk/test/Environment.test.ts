import { describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
import * as Environment from "../src/Environment.ts"
import fixtures from "./fixtures/environment.json" with { type: "json" }

const Case = Schema.Struct({
  case: Schema.String,
  variables: Schema.Record(Schema.String, Schema.String),
  given: Schema.optional(Schema.Struct({
    model: Schema.optional(Schema.String),
    key: Schema.optional(Schema.String),
    source: Schema.optional(Schema.String)
  })),
  chosen: Schema.Struct({
    model: Schema.optional(Schema.String),
    key: Schema.optional(Schema.String),
    source: Schema.String
  })
})

describe("Environment.choose", () => {
  for (const each of Schema.decodeUnknownSync(Schema.Array(Case))(fixtures)) {
    it(each.case, () => {
      expect(Environment.choose(each.variables, each.given ?? {})).toEqual({
        model: each.chosen.model,
        key: each.chosen.key,
        source: each.chosen.source
      })
    })
  }
})

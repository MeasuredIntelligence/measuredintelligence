import { describe, expect, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import * as Scores from "../../src/vitest/Scores.ts"
import fixtures from "../fixtures/attempts.json" with { type: "json" }

const Case = Schema.Struct({
  case: Schema.String,
  attempt: Schema.Struct({
    state: Schema.String,
    errors: Schema.Array(Schema.Struct({ name: Schema.optional(Schema.String), message: Schema.String })),
    seen: Schema.Number,
    meta: Schema.Record(Schema.String, Schema.Json),
    scores: Schema.Record(
      Schema.String,
      Schema.Struct({ score: Schema.Number, reason: Schema.optional(Schema.String) })
    )
  }),
  result: Schema.NullOr(Schema.Json)
})

describe("Scores.resultOf", () => {
  for (const each of Schema.decodeUnknownSync(Schema.Array(Case))(fixtures)) {
    it(each.case, () => {
      const result = Scores.resultOf({ ...each.attempt, scores: new Map(Object.entries(each.attempt.scores)) })

      expect(Option.getOrNull(result)).toEqual(each.result)
    })
  }
})

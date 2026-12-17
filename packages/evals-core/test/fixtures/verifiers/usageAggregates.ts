import { Usage } from "@measuredintelligence/evals-core"
import { Schema } from "effect"
import json from "./usage_aggregates.json" with { type: "json" }

const UsageAggregates = Schema.Struct({
  cases: Schema.Array(Schema.Struct({
    name: Schema.String,
    usages: Schema.Array(Usage.Usage),
    aggregate: Schema.NullOr(Usage.Usage)
  }))
})

export const usageAggregates = Schema.decodeUnknownSync(UsageAggregates)(json)

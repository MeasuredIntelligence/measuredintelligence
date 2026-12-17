import { Ids, Message, Usage } from "@measuredintelligence/evals-core"
import { Schema } from "effect"
import json from "./judge_calls.json" with { type: "json" }

const JudgeCalls = Schema.Struct({
  cases: Schema.Array(Schema.Struct({
    name: Schema.String,
    judge: Ids.ScorerName,
    model: Ids.ModelId,
    messages: Schema.Array(Message.Message),
    content: Schema.NullOr(Schema.String),
    parsed: Schema.NullOr(Schema.Json),
    usage: Schema.NullOr(Usage.Usage),
    judge_calls: Schema.Array(Schema.Json)
  }))
})

export const judgeCalls = Schema.decodeUnknownSync(JudgeCalls)(json)

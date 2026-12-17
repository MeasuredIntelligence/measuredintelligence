import { Ids, JudgeCall, ModelCall, ReplayEnv, ReplayTask, Trace } from "@measuredintelligence/evals-core"
import { Schema } from "effect"
import json from "./export.json" with { type: "json" }

const Export = Schema.Struct({
  cases: Schema.Array(Schema.Struct({
    name: Schema.String,
    config: ReplayEnv.Config,
    task: ReplayTask.Data,
    run: Ids.RunId,
    result: Ids.Hex128,
    attempts: Schema.Array(Schema.Struct({
      index: ReplayTask.MessageIndex,
      trace: Trace.Trace,
      rewards: Trace.Rewards,
      metrics: Trace.Metrics,
      judge_calls: Schema.Array(JudgeCall.JudgeCall)
    })),
    scores: ReplayEnv.EpisodeScores,
    trajectory_call: Schema.NullOr(JudgeCall.JudgeCall),
    errors: Schema.NullOr(Schema.NonEmptyArray(ModelCall.Error)),
    episode: Schema.Record(Schema.String, Schema.Json)
  }))
})

export const exportEpisodes = Schema.decodeUnknownSync(Export)(json)

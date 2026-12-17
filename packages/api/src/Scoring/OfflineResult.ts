import { Score, Time } from "@measuredintelligence/evals-core/schemas"
import { Schema, Struct } from "effect"

const Tally = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const Progress = Schema.Struct({
  scenarios: Tally,
  trials: Tally,
  passed: Tally,
  failed: Tally,
  lastReportedAt: Schema.optional(Time.EpochMillis).annotateKey({
    description: "When its last report was stored. Absent until one is."
  })
}).annotate({ identifier: "OfflineRunProgress" })

export type Progress = typeof Progress.Type

export const Check = Score.ScorerScores.mapFields(Struct.assign({
  failed: Schema.Struct({ trials: Tally, scenarios: Tally }).annotate({
    identifier: "OfflineRunCheckFailed",
    description: "The runs of scenarios this check scored below 1, and how many scenarios they are runs of"
  }),
  reason: Schema.optional(Score.Reason).annotateKey({
    description: "The reason the harness gave the check's lowest score, the first scenario's on a tie. Absent when " +
      "it scored nothing below 1, or gave that score no reason."
  })
})).annotate({ identifier: "OfflineRunCheck" })

export type Check = typeof Check.Type

export const OfflineResult = Schema.Struct({
  progress: Progress,
  episodes: Schema.optional(Score.Summary),
  scorers: Schema.Array(Check)
}).annotate({ identifier: "OfflineRunResult" })

export type OfflineResult = typeof OfflineResult.Type

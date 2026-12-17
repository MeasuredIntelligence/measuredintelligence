import { Score, Time } from "@measuredintelligence/evals-core/schemas"
import { Schema } from "effect"
import * as Window from "../Activity/Window.ts"
import { ModelId, WorkloadName, WorkloadTitle } from "../Ids.ts"
import * as RequestAnalytics from "../Inference/RequestAnalytics.ts"

export const Facts = Schema.Struct({
  turns: Schema.optional(Schema.Finite),
  tokens: Schema.optional(Schema.Finite),
  durationMs: Schema.optional(Time.Millis),
  durationP95Ms: Schema.optional(Time.Millis)
}).annotate({ identifier: "SessionFacts" })

export type Facts = typeof Facts.Type

export const Tile = Schema.Struct({
  workload: WorkloadName,
  title: Schema.optional(WorkloadTitle),
  live: Schema.Boolean,
  lastTurn: Schema.optional(Time.EpochMillis),
  sessions: Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  quality: Schema.Array(Schema.NullOr(Score.Summary)),
  facts: Facts
}).annotate({ identifier: "SessionTile" })

export type Tile = typeof Tile.Type

export const Tiles = Schema.Struct({
  grid: Window.Grid,
  tiles: Schema.Array(Tile)
}).annotate({ identifier: "SessionTiles" })

export type Tiles = typeof Tiles.Type

const Tally = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const Served = Schema.Struct({ model: ModelId, sessions: Tally }).annotate({ identifier: "SessionServed" })

const ProductionScore = Schema.Struct({ sessions: Tally, median: Score.Score }).annotate({
  identifier: "SessionProductionScore",
  description: "Production's own scores, over the sessions a run scored production on: each session's score is the " +
    "mean of its branches' scores in the newest run that scored it"
})

export const Production = Schema.Struct({
  grid: Window.Grid,
  sessions: Tally,
  facts: Facts,
  replayed: Tally.annotateKey({
    description:
      "How many of them a run replayed: a replay run of a taskset that holds one, whatever subjects it scored"
  }),
  productionScore: Schema.optional(ProductionScore).annotateKey({
    description: "Production's median score over the sessions a run scored production on. Absent when none did: a " +
      "run scores production only when it is one of its subjects."
  }),
  models: Schema.Array(Served).annotateKey({
    description: "How many of them each model served, the most first: the model its last call was served by"
  }),
  traffic: Schema.optional(RequestAnalytics.Counts).annotateKey({
    description: "The requests the Gateway served the workload over the grid, and how many failed: sampled, so " +
      "approximate at high volume, and about a minute old at most. Absent when they couldn't be read."
  })
}).annotate({ identifier: "SessionProduction" })

export type Production = typeof Production.Type

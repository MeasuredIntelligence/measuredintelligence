import { Time } from "@measuredintelligence/evals-core/schemas"
import { Number, Option, Order, Schema, Struct } from "effect"
import * as Breakdown from "../Activity/Breakdown.ts"
import * as Window from "../Activity/Window.ts"

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const Counts = Schema.Struct({ requests: Count, errors: Count }).annotate({ identifier: "TrafficCounts" })

export type Counts = typeof Counts.Type

export const counted: Breakdown.Cell<Counts> = {
  order: Order.mapInput(Order.Number, ({ requests }: Counts) => requests),
  reducer: Struct.makeReducer({ requests: Number.ReducerSum, errors: Number.ReducerSum })
}

export const Bucket = Schema.Struct({ at: Time.EpochMillis, ...Counts.fields, p95Ms: Schema.optional(Time.Millis) })
  .annotate({ identifier: "TrafficBucket" })

export type Bucket = typeof Bucket.Type

export const SeriesCell = Schema.Struct({ at: Time.EpochMillis, key: Breakdown.Key, ...Counts.fields }).annotate({
  identifier: "TrafficSeriesCell"
})

export type SeriesCell = typeof SeriesCell.Type

export const Traffic = Schema.Struct({
  grid: Window.Grid,
  buckets: Schema.Array(Bucket),
  series: Schema.Array(Breakdown.Series(Counts, "TrafficSeries"))
}).annotate({ identifier: "Traffic" })

export type Traffic = typeof Traffic.Type

export const trafficOf = (
  grid: Window.Grid,
  served: ReadonlyArray<Bucket>,
  seriesCells: ReadonlyArray<SeriesCell>
): Traffic => {
  const starts = Window.starts(grid)
  const buckets: Array<Bucket> = starts.map((at) => ({ at, ...counted.reducer.initialValue }))

  for (const bucket of served) {
    const index = Option.getOrUndefined(Window.bucketOf(grid, bucket.at))

    if (index !== undefined) buckets[index] = { ...bucket, at: starts[index] ?? bucket.at }
  }

  const series = Breakdown.seriesOf(
    grid,
    seriesCells.map((cell) => ({ at: cell.at, key: cell.key, value: cell })),
    counted
  )

  return { grid, buckets, series }
}

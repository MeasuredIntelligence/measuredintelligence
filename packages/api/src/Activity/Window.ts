import { Time } from "@measuredintelligence/evals-core/schemas"
import { Array as Arr, Duration, Option, Schema } from "effect"

export const Range = Schema.Literals(["24h", "7d", "30d"]).annotate({ identifier: "ActivityRange" })

export type Range = typeof Range.Type

export const Grid = Schema.Struct({
  start: Time.EpochMillis,
  step: Time.Millis,
  count: Schema.Int.check(Schema.isGreaterThan(0))
}).annotate({ identifier: "ActivityGrid" })

export type Grid = typeof Grid.Type

type Unit = "line" | "columns" | "tiles"

const HOUR = Duration.toMillis(Duration.hours(1))

const DAY = Duration.toMillis(Duration.days(1))

const cuts: Record<Range, Record<Unit, { readonly step: Time.Millis; readonly count: number }>> = {
  "24h": {
    line: { step: Time.Millis.make(HOUR), count: 24 },
    columns: { step: Time.Millis.make(HOUR), count: 24 },
    tiles: { step: Time.Millis.make(HOUR), count: 24 }
  },
  "7d": {
    line: { step: Time.Millis.make(HOUR), count: 168 },
    columns: { step: Time.Millis.make(DAY), count: 7 },
    tiles: { step: Time.Millis.make(6 * HOUR), count: 28 }
  },
  "30d": {
    line: { step: Time.Millis.make(6 * HOUR), count: 120 },
    columns: { step: Time.Millis.make(DAY), count: 30 },
    tiles: { step: Time.Millis.make(DAY), count: 30 }
  }
}

export const gridOf = (range: Range, now: Time.EpochMillis, unit: Unit): Grid => {
  const { step, count } = cuts[range][unit]
  const current = Math.floor(now / step) * step

  return { start: Time.EpochMillis.make(current - (count - 1) * step), step, count }
}

export const starts = (grid: Grid): ReadonlyArray<Time.EpochMillis> =>
  Arr.makeBy(grid.count, (index) => Time.EpochMillis.make(grid.start + index * grid.step))

export const bucketOf = (grid: Grid, at: Time.EpochMillis): Option.Option<number> => {
  const index = Math.floor((at - grid.start) / grid.step)

  return index >= 0 && index < grid.count ? Option.some(index) : Option.none()
}

export const endOf = (grid: Grid) => Time.EpochMillis.make(grid.start + grid.count * grid.step)

export const isDaily = (grid: Grid) => grid.step % DAY === 0

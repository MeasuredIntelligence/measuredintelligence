import type { Time } from "@measuredintelligence/evals-core/schemas"
import { Array as Arr, Match, Option, Order, type Reducer, Result, Schema } from "effect"
import { ModelId, WorkloadName, WorkloadTitle } from "../Ids.ts"
import * as Window from "./Window.ts"

export const Key = Schema.TaggedUnion({
  Workload: { name: WorkloadName, title: Schema.optional(WorkloadTitle) },
  Model: { id: ModelId },
  Other: { count: Schema.Int.check(Schema.isGreaterThan(0)) },
  Untagged: {}
}).annotate({ identifier: "BreakdownKey" })

export type Key = typeof Key.Type

export const idOf = (key: Key): string =>
  Match.valueTags(key, {
    Workload: ({ name }) => `workload:${name}`,
    Model: ({ id }) => `model:${id}`,
    Other: () => "other",
    Untagged: () => "untagged"
  })

export const titled = <A>(
  series: ReadonlyArray<Series<A>>,
  titles: ReadonlyMap<WorkloadName, WorkloadTitle>
): ReadonlyArray<Series<A>> =>
  series.map((each) =>
    Match.valueTags(each.key, {
      Workload: ({ name }) => {
        const title = titles.get(name)

        return title === undefined ? each : { ...each, key: Key.cases.Workload.make({ name, title }) }
      },
      Model: () => each,
      Other: () => each,
      Untagged: () => each
    })
  )

export const Series = <C extends Schema.Top>(Cell: C, identifier: string) =>
  Schema.Struct({ key: Key, cells: Schema.Array(Cell), total: Cell }).annotate({ identifier })

export interface Series<A> {
  readonly key: Key
  readonly cells: ReadonlyArray<A>
  readonly total: A
}

export interface Cell<A> {
  readonly order: Order.Order<A>
  readonly reducer: Reducer.Reducer<A>
}

export const fold = <A>(series: ReadonlyArray<Series<A>>, top: number, cell: Cell<A>): ReadonlyArray<Series<A>> => {
  const [untagged, named] = Arr.partition(series, (each) =>
    Match.valueTags(each.key, {
      Untagged: () => Result.succeed(each),
      Workload: () => Result.fail(each),
      Model: () => Result.fail(each),
      Other: () => Result.fail(each)
    }))

  const ranked = Arr.sort(
    named,
    Order.combine(
      Order.flip(Order.mapInput(cell.order, ({ total }: Series<A>) => total)),
      Order.mapInput(Order.String, ({ key }: Series<A>) => idOf(key))
    )
  )

  const [first, ...more] = ranked.slice(top)

  const other: ReadonlyArray<Series<A>> = first === undefined ? [] : [{
    key: Key.cases.Other.make({ count: more.length + 1 }),
    cells: more.reduce((sums, { cells }) => Arr.zipWith(sums, cells, cell.reducer.combine), first.cells),
    total: cell.reducer.combineAll([first.total, ...more.map(({ total }) => total)])
  }]

  return [...ranked.slice(0, top), ...other, ...untagged]
}

const NAMED = 5

export const seriesOf = <A>(
  grid: Window.Grid,
  rows: ReadonlyArray<{ readonly at: Time.EpochMillis; readonly key: Key; readonly value: A }>,
  cell: Cell<A>
): ReadonlyArray<Series<A>> => {
  const byKey = new Map<string, { readonly key: Key; readonly cells: Array<A> }>()

  for (const { at, key, value } of rows) {
    const index = Option.getOrUndefined(Window.bucketOf(grid, at))

    if (index === undefined) continue

    const id = idOf(key)
    let each = byKey.get(id)

    if (each === undefined) {
      each = { key, cells: Arr.makeBy(grid.count, () => cell.reducer.initialValue) }
      byKey.set(id, each)
    }

    each.cells[index] = cell.reducer.combine(each.cells[index] ?? cell.reducer.initialValue, value)
  }

  const series = Array.from(
    byKey.values(),
    ({ cells, key }): Series<A> => ({ key, cells, total: cell.reducer.combineAll(cells) })
  )

  return fold(series, NAMED, cell)
}

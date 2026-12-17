import { Wire } from "@measuredintelligence/evals-core/schemas"
import { Effect, Option, Result, Schema } from "effect"

export const COUNTED = 10_000

const Tally = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const Total = Schema.Struct({
  count: Tally,
  more: Schema.Boolean
}).annotate({
  identifier: "PageTotal",
  description: "How many the whole list holds: `count`, exact while `more` is false. With `more`, it holds more than " +
    "10,000, or, for a list whose filter is read along a scan (runs filtered by status, source, kind, model or " +
    "label), more than 10,000 rows were in the scan's reach, and `count` counts only the matches among the newest of them"
})

export type Total = typeof Total.Type

export const pageWith = <Item extends Schema.Top, Cursor extends Schema.Top, const Fields extends Schema.Struct.Fields>(
  identifier: string,
  Item: Item,
  Cursor: Cursor,
  fields: Fields
) =>
  Schema.Struct({
    ...fields,
    items: Schema.Array(Item),
    next: Schema.optional(Cursor).annotateKey({
      description: "Pass it as `cursor`, with the same filters, for the page after this one. Absent on the last page."
    }),
    total: Total
  }).annotate({ identifier })

export const page = <Item extends Schema.Top, Cursor extends Schema.Top>(
  identifier: string,
  Item: Item,
  Cursor: Cursor
) => pageWith(identifier, Item, Cursor, {})

export const totalOf = (counted: number): Total => ({ count: Math.min(counted, COUNTED), more: counted > COUNTED })

export const totalWithin = (counted: number, read: number): Total => ({
  count: Math.min(counted, COUNTED),
  more: counted > COUNTED || read > COUNTED
})

export const ByTime = Schema.Literals(["newest", "oldest"]).annotate({
  identifier: "PageByTime",
  description: "The order to list in: `newest` first (the default) or `oldest` first"
})

export type ByTime = typeof ByTime.Type

export const slice = <A, Cursor>(
  all: ReadonlyArray<A>,
  keyOf: (item: A) => Cursor,
  cursor: Option.Option<Cursor>,
  size: number
): Result.Result<{ readonly items: Array<A>; readonly next?: Cursor; readonly total: Total }, Cursor> => {
  const from = Option.match(cursor, {
    onNone: () => 0,
    onSome: (after) => all.findIndex((item) => keyOf(item) === after) + 1
  })

  if (from === 0 && Option.isSome(cursor)) return Result.fail(cursor.value)

  const items = all.slice(from, from + size)
  const last = items.at(-1)

  return Result.succeed(Wire.compact({
    items,
    next: from + size < all.length && last !== undefined ? keyOf(last) : undefined,
    total: totalOf(all.length)
  }))
}

export const every = <A, Cursor, E, R>(
  read: (cursor: Option.Option<Cursor>) => Effect.Effect<
    { readonly items: ReadonlyArray<A>; readonly next?: Cursor | undefined },
    E,
    R
  >
): Effect.Effect<Array<A>, E, R> =>
  Effect.gen(function*() {
    const all: Array<A> = []
    let cursor = Option.none<Cursor>()

    do {
      const answered = yield* read(cursor)
      all.push(...answered.items)
      cursor = Option.fromUndefinedOr(answered.next)
    } while (Option.isSome(cursor))

    return all
  })

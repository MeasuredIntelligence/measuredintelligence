import { Labels as EvalsLabels } from "@measuredintelligence/evals-core/schemas"
import { Record, Result, Schema, SchemaTransformation } from "effect"

export const Key = EvalsLabels.Key

export type Key = EvalsLabels.Key

export const Value = EvalsLabels.Value

export type Value = EvalsLabels.Value

export const Labels = EvalsLabels.Labels

export type Labels = EvalsLabels.Labels

export const MAX = 16

export class TooMany extends Schema.TaggedError<TooMany>()("LabelsTooMany", {
  count: Schema.Int,
  ceiling: Schema.Int
}, { httpApiStatus: 400, description: "The labels written are `count`, more than one object carries (`ceiling`)." }) {}

export const check = (labels: Labels): Result.Result<Labels, TooMany> => {
  const count = Record.size(labels)

  return count > MAX ? Result.fail(new TooMany({ count, ceiling: MAX })) : Result.succeed(labels)
}

export const Filter = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Struct({ key: Key, value: Schema.optional(Value) }),
    SchemaTransformation.transform<{ readonly key: string; readonly value?: string | undefined }, string>({
      decode: (text) => {
        const at = text.indexOf("=")

        return at < 0 ? { key: text } : { key: text.slice(0, at), value: text.slice(at + 1) }
      },
      encode: ({ key, value }) => value === undefined ? key : `${key}=${value}`
    })
  )
).annotate({ identifier: "LabelFilter" })

export type Filter = typeof Filter.Type

export const Filters = Schema.ArrayEnsure(Filter)

export type Filters = typeof Filters.Type

export const ignoredReasons = ["too_many", "invalid_key", "invalid_value"] as const

export type IgnoredReason = typeof ignoredReasons[number]

const decodeKey = Schema.decodeUnknownResult(Key)

const decodeValue = Schema.decodeUnknownResult(Value)

const labelOf = (item: string): Result.Result<readonly [Key, Value], IgnoredReason> => {
  const at = item.indexOf("=")
  const key = decodeKey(at < 0 ? item : item.slice(0, at).trim())
  const value = decodeValue(at < 0 ? "" : item.slice(at + 1).trim())

  if (Result.isFailure(key)) return Result.fail("invalid_key")

  if (Result.isFailure(value)) return Result.fail("invalid_value")

  return Result.succeed([key.success, value.success])
}

export const parseHeader = (header: string): Result.Result<Labels, IgnoredReason> =>
  Result.all(header.split(",").map((item) => item.trim()).filter((item) => item !== "").map(labelOf)).pipe(
    Result.map((entries) => Object.fromEntries(entries)),
    Result.filterOrFail((labels) => Object.keys(labels).length <= MAX, (): IgnoredReason => "too_many")
  )

export const merge = (older: Labels, newer: Labels): Labels =>
  Record.reduce(
    newer,
    older,
    (merged, value, key) =>
      Record.has(merged, key) || Record.size(merged) < MAX ? Record.set(merged, key, value) : merged
  )

/**
 * Mirror of verifiers' `Usage` (`verifiers/v1/types.py:122`). As there, `prompt_tokens` excludes cache reads
 * (`cached_input_tokens`), which verifiers' `input_tokens` adds back, and reasoning tokens are part of
 * `completion_tokens`, not added to it. {@link aggregate} ports `Usage.aggregate` (`types.py:152-174`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { Array as Arr, Option, Schema } from "effect"
import * as Wire from "../Wire.ts"

export const Usage = Schema.Struct({
  prompt_tokens: Schema.Int.annotate({
    description:
      "Input tokens not read from the prompt cache. Unlike Chat Completions' `prompt_tokens`, it leaves out " +
      "`cached_input_tokens`: the call's whole input is the two added."
  }),
  completion_tokens: Schema.Int.annotate({ description: "Output tokens, `reasoning_tokens` included." }),
  cached_input_tokens: Schema.optionalKey(Schema.NullOr(Schema.Int)).annotate({
    description: "Input tokens read from the prompt cache, which `prompt_tokens` leaves out."
  }),
  reasoning_tokens: Schema.optionalKey(Schema.NullOr(Schema.Int)).annotate({
    description: "The part of `completion_tokens` the model spent reasoning."
  }),
  cost: Schema.optionalKey(Schema.NullOr(Schema.Finite))
}).annotate({ identifier: "Usage" })

export type Usage = typeof Usage.Type

const sum = (values: ReadonlyArray<number>): number => values.reduce((total, value) => total + value, 0)

const reported = (usages: ReadonlyArray<Usage>, field: "cached_input_tokens" | "reasoning_tokens" | "cost") => {
  const values = usages.flatMap((usage) => usage[field] ?? [])

  return values.length === 0 ? undefined : sum(values)
}

export const aggregate = (usages: ReadonlyArray<Usage>): Option.Option<Usage> =>
  Arr.isReadonlyArrayNonEmpty(usages)
    ? Option.some(Wire.compact<Usage>({
      prompt_tokens: sum(usages.map((usage) => usage.prompt_tokens)),
      completion_tokens: sum(usages.map((usage) => usage.completion_tokens)),
      cached_input_tokens: reported(usages, "cached_input_tokens"),
      reasoning_tokens: reported(usages, "reasoning_tokens"),
      cost: reported(usages, "cost")
    }))
    : Option.none()

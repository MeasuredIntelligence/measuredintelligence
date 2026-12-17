import { Schema } from "effect"
import { NAME_PATTERN } from "../Ids.ts"

export const Key = Schema.String.check(Schema.isPattern(NAME_PATTERN)).pipe(Schema.brand("LabelKey")).annotate({
  identifier: "LabelKey",
  description: "Lowercase letters, digits, `.`, `_` and `-`, starting with a letter or digit; at most 63 characters."
})

export type Key = typeof Key.Type

export const Value = Schema.String.check(
  Schema.isPattern(/^(?:[A-Za-z0-9._:/@+-](?:[A-Za-z0-9 ._:/@+-]{0,126}[A-Za-z0-9._:/@+-])?)?$/)
).pipe(Schema.brand("LabelValue")).annotate({
  identifier: "LabelValue",
  description: "Letters, digits, spaces and `. _ : / @ + -`, not starting or ending with a space; at most 128 " +
    "characters. Empty for a bare tag."
})

export type Value = typeof Value.Type

export const Labels = Schema.Record(Key, Value).annotate({
  identifier: "Labels",
  description: "Labels, each `key: value`; a bare tag's value is empty. A listing's `label` filter finds what " +
    "carries them."
})

export type Labels = typeof Labels.Type

/**
 * Mirror of verifiers' `Tool` (`verifiers/v1/types.py:100`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { Schema } from "effect"

export const Name = Schema.String.pipe(Schema.brand("ToolName")).annotate({ identifier: "ToolName" })

export type Name = typeof Name.Type

export const Tool = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.optionalKey(Schema.String),
    name: Name,
    namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
    description: Schema.optionalKey(Schema.String),
    parameters: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    strict: Schema.optionalKey(Schema.NullOr(Schema.Boolean))
  }),
  [Schema.Record(Schema.String, Schema.Json)]
).annotate({ identifier: "Tool" })

export type Tool = typeof Tool.Type

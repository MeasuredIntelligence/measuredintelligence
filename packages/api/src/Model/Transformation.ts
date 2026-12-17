import { Schema } from "effect"

export const Transformation = Schema.Union([]).annotate({ identifier: "Transformation" })

export type Transformation = typeof Transformation.Type

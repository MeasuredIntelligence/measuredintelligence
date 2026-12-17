import { Schema } from "effect"
import * as ReplayConfig from "./ReplayConfig.ts"

export const EnvConfig = Schema.Union([ReplayConfig.Config]).annotate({ identifier: "EnvConfig" }).pipe(
  Schema.toTaggedUnion("id")
)

export type EnvConfig = typeof EnvConfig.Type

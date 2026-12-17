import { Schema } from "effect"
import { toolsMatching } from "../internal/scoringFields.ts"

export { called } from "../internal/scoringFields.ts"

export const TurnMatch = Schema.Struct({
  tools: toolsMatching("The turns it matches, by the tools each called", "any tool", "every turn")
}).annotate({ identifier: "TurnMatch" })

export type TurnMatch = typeof TurnMatch.Type

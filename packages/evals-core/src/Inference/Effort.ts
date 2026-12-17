import { Schema } from "effect"

export const Effort = Schema.Literals(["none", "minimal", "low", "medium", "high", "xhigh", "max"]).annotate({
  identifier: "SettingsEffort"
})

export type Effort = typeof Effort.Type

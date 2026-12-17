import { Option, Schema } from "effect"
import { ScorerName } from "../Ids.ts"
import * as JudgeConfig from "./JudgeConfig.ts"
import { DecoratedFunctionConfig, RewardFunctionConfig } from "./RewardFunctionConfig.ts"

export const TaskConfig = Schema.Struct({
  judges: Schema.optionalKey(Schema.Array(JudgeConfig.JudgeConfig)),
  stops: Schema.optionalKey(Schema.Record(Schema.String, DecoratedFunctionConfig)),
  metrics: Schema.optionalKey(Schema.Record(ScorerName, DecoratedFunctionConfig)),
  rewards: Schema.optionalKey(Schema.Record(ScorerName, RewardFunctionConfig))
}).check(Schema.makeFilter((config) => {
  const issues: Array<Schema.FilterIssue> = []
  const seen = new Set<string>()

  for (const [i, judge] of (config.judges ?? []).entries()) {
    if (!judge.id) issues.push({ path: ["judges", i, "id"], issue: "each judge needs an `id` (a judge plugin)" })
    const named = JudgeConfig.key(judge)

    if (Option.isNone(named)) continue
    const key = named.value

    if (seen.has(key)) {
      issues.push({ path: ["judges", i], issue: `two judges share the reward key "${key}"; give each a distinct name` })
    }

    seen.add(key)
  }

  return issues
})).annotate({ identifier: "TaskConfig" })

export type TaskConfig = typeof TaskConfig.Type

import { Record, Schema } from "effect"
import { ScorerName } from "../Ids.ts"
import * as Described from "../internal/described.ts"
import type * as Trace from "../Verifiers/Trace.ts"

export const Weight = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))

export const Score = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })).pipe(Schema.brand("Score"))
  .annotate({ identifier: "Score" })

export type Score = typeof Score.Type

export const Reason = Schema.String.pipe(Schema.brand("JudgeReason")).annotate({ identifier: "JudgeReason" })

export type Reason = typeof Reason.Type

interface Scores {
  readonly rewards: Trace.Rewards
  readonly metrics: Trace.Metrics
}

export const attempt = ({ metrics, rewards }: Scores, required: ReadonlyArray<ScorerName>): Score | null => {
  if (failsRequired({ metrics, rewards }, required)) return Score.make(0)

  let weighted = 0
  let weights = 0

  for (const reward of Record.values(rewards)) {
    if (reward === null) continue

    const weight = reward.weight ?? 1
    weighted += Score.make(reward.score) * weight
    weights += weight
  }

  return weights > 0 ? Score.make(weighted / weights) : null
}

const failsRequired = ({ metrics, rewards }: Scores, required: ReadonlyArray<ScorerName>): boolean =>
  required.some((name) => {
    const score = rewards[name]?.score ?? metrics[name]

    return score != null && score < 1
  })

export const normalize = ({ metrics, rewards }: Scores, required: ReadonlyArray<ScorerName>): Trace.Rewards => {
  const total = Record.values(rewards).reduce((sum, reward) => sum + (reward === null ? 0 : reward.weight ?? 1), 0)
  const zeroed = failsRequired({ metrics, rewards }, required) || total === 0

  return Record.map(
    rewards,
    (reward) => reward === null ? null : { score: reward.score, weight: zeroed ? 0 : (reward.weight ?? 1) / total }
  )
}

const mean = (scores: ReadonlyArray<Score>): Score =>
  Score.make(scores.reduce((sum, score) => sum + score, 0) / scores.length)

const modes = {
  mean: { gives: "their mean", combine: mean },
  min: { gives: "the lowest of them", combine: (scores) => Score.make(Math.min(...scores)) },
  "all-pass": {
    gives: "1 when every one scores 1, else 0",
    combine: (scores) => Score.make(scores.every((score) => score >= 1) ? 1 : 0)
  },
  any: {
    gives: "1 when any one scores 1, else 0",
    combine: (scores) => Score.make(scores.some((score) => score >= 1) ? 1 : 0)
  }
} satisfies Record<
  string,
  { readonly gives: string; readonly combine: (scores: readonly [Score, ...Array<Score>]) => Score }
>

export const Mode = Schema.Literals(Record.keys(modes)).annotate({
  identifier: "ScoreMode",
  description: Described.values(Described.literals(Record.map(modes, ({ gives }) => gives)))
})

export type Mode = typeof Mode.Type

export const episode = (scores: ReadonlyArray<Score>, mode: Mode): Score | null => {
  const [first, ...rest] = scores

  return first === undefined ? null : modes[mode].combine([first, ...rest])
}

export const Summary = Schema.Struct({
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  mean: Score,
  median: Score
}).annotate({ identifier: "ScoreSummary" })

export type Summary = typeof Summary.Type

export const ScorerScores = Schema.Struct({
  scorer: ScorerName,
  scores: Summary
}).annotate({ identifier: "ScorerScores" })

export type ScorerScores = typeof ScorerScores.Type

export const summarize = (scores: readonly [Score, ...Array<Score>]): Summary => {
  const sorted = scores.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)

  return {
    count: sorted.length,
    mean: mean(sorted),
    median: sorted.length % 2 === 1 ? sorted[middle]! : mean([sorted[middle - 1]!, sorted[middle]!])
  }
}

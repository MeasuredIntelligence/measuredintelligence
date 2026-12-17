import { Arbitrary, Match, Option, Record, Schema } from "effect"
import { ScorerName } from "../../Ids.ts"
import type * as Env from "../../Scoring/Env.ts"
import * as ReplayEnv from "../../Scoring/ReplayEnv.ts"
import * as Score from "../../Scoring/Score.ts"
import * as Scorers from "../../Scoring/Scorers.ts"
import * as Criterion from "../../Verifiers/Criterion.ts"

const roles = Arbitrary.schema(Schema.Literals(["reward", "metric", "none"]))

const same_call = { scorer: "match", weight: 1 } as const

const PARTLY = Criterion.Choice.make("partly")

const CRITERION = ScorerName.make("dummy")

const CHECK = ScorerName.make("dummy_check")

const CHOICES = [Criterion.Choice.make("no"), PARTLY, Criterion.Choice.make("yes")]

export const configs = Arbitrary.map(
  Arbitrary.all({
    points: Arbitrary.schema(ReplayEnv.Points),
    replies: roles,
    mode: Arbitrary.schema(Score.Mode),
    trajectory: roles,
    checked: roles,
    check: Arbitrary.schema(ReplayEnv.Check),
    judge: Arbitrary.schema(ReplayEnv.TrajectoryJudge),
    baseline: Arbitrary.schema(ReplayEnv.TasksetHelpers.fields.fromBaseline),
    text: Arbitrary.schema(Scorers.ExplainedCriterion.fields.text),
    meaning: Arbitrary.schema(Scorers.ChoiceMeaning),
    perCall: Arbitrary.schema(Scorers.CriteriaSettings.fields.perCall),
    notApplicable: Arbitrary.schema(Scorers.ExplainedCriterion.fields.notApplicable)
  }),
  (
    { baseline, check, checked, judge, meaning, mode, notApplicable, perCall, points, replies, text, trajectory }
  ): Env.EnvConfig => {
    const scorers = (
      role: "reward" | "metric",
      generated: Option.Option<ReplayEnv.Check>
    ): ReplayEnv.EpisodeScorerConfigs => ({
      replies: replies === role ? { mode } : null,
      trajectory: trajectory === role ? judge : null,
      checks: checked === role && Option.isSome(generated) ? { [CHECK]: generated.value } : {}
    })

    const kept = Record.toEntries(baseline.judges).filter(([name]) =>
      !(name in baseline.rewards || name in baseline.metrics)
    )

    const groups = kept.filter((_, i) => i % 2 === 1)

    const recorded = new Set(groups.map(([name]) => Scorers.criterionMetric(name, CRITERION)))

    const rewards = Record.filter(
      replies === "none" ? baseline.rewards : { ...baseline.rewards, [ScorerName.make("same_call")]: same_call },
      (_, name) => !recorded.has(name)
    )

    const metrics = Record.filter(baseline.metrics, (_, name) => !recorded.has(name) && !(name in rewards))

    const judges = Record.filter(
      Record.fromEntries(kept.filter((_, i) => i % 2 === 0)),
      (_, name) => !recorded.has(name)
    )

    const names = [
      ...Record.keys(rewards),
      ...Record.keys(metrics),
      ...Record.keys(judges),
      ...groups.map(([name]) => name)
    ]

    const of = names[0]

    const generated = names.includes(CHECK) ? Option.none<ReplayEnv.Check>() : Match.valueTags(check, {
      of: (form): Option.Option<ReplayEnv.Check> => of === undefined ? Option.none() : Option.some({ ...form, of }),
      calls: (form) => Option.some<ReplayEnv.Check>(form)
    })

    return {
      id: "replay",
      points,
      episode: { rewards: scorers("reward", generated), metrics: scorers("metric", generated) },
      taskset: {
        fromBaseline: { rewards, metrics, judges },
        criteria: Record.fromEntries(
          groups.map(([name, { askTwice, context, model, turns, weight }]): readonly [
            ScorerName,
            ReplayEnv.CriteriaGroup
          ] => [
            name,
            {
              model,
              reasoningEffort: null,
              weight,
              turns,
              context,
              perCall,
              criteria: [{
                name: CRITERION,
                text,
                weight: 1,
                choices: CHOICES,
                meanings: { [PARTLY]: meaning },
                notApplicable
              }],
              askTwice
            }
          ])
        )
      },
      required: []
    }
  }
)

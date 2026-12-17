import { Array as Arr, Effect, Match, Option, Predicate, Record, Schema, Struct } from "effect"
import { ModelId, ScorerName } from "../Ids.ts"
import * as Effort from "../Inference/Effort.ts"
import * as Described from "../internal/described.ts"
import {
  askTwiceField,
  called,
  maxCharsField,
  scorersFor,
  type SubjectKind,
  toolsMatching,
  toolsShownField,
  TURNS
} from "../internal/scoringFields.ts"
import * as Tool from "../internal/verifiersTool.ts"
import * as ModelCall from "../Verifiers/ModelCall.ts"
import * as Score from "./Score.ts"
import * as ScorerConfig from "./ScorerConfig.ts"
import * as TurnMatch from "./TurnMatch.ts"

const SAMPLE_EXPECTED = `{ type: "sample", k: n }`

const SAMPLE_MEANING =
  "at the first and last matching turns, and up to k matching turns between them, the same ones in every run"

const SamplePoints = Schema.Struct({
  type: Schema.tag("sample").annotateKey({
    description: "Completion points sampled from the trace: always \"sample\"."
  }),
  k: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotateKey({
    description: "How many matching turns between the first and last are completion points, at most."
  })
}).annotate({ identifier: "SamplePoints", expected: SAMPLE_EXPECTED, description: SAMPLE_MEANING })

const namedPoints = {
  all: "at every matching turn",
  last: "at the last matching turn only"
}

const Take = Schema.Union([Schema.Literals(Record.keys(namedPoints)), SamplePoints]).annotate({
  identifier: "PointsTake",
  description: Described.values([
    ...Described.literals(namedPoints),
    [SAMPLE_EXPECTED, SAMPLE_MEANING]
  ])
})

export const Points = TurnMatch.TurnMatch.mapFields(Struct.assign({
  tools: toolsMatching(
    "The turns that can be points, by the tools production called at each: matched on the recorded turn, since " +
      "nothing has replied when they are picked, unlike a judge's or criteria group's `turns`, which matches the " +
      "reply by default",
    "each must be one a task in the taskset calls",
    "every turn"
  ),
  take: Take.annotateKey({
    description: Described.oneOf("Which of the turns `tools` match are completion points, one of:", Take)
  })
})).annotate({ identifier: "Points" })

export type Points = typeof Points.Type

const RepliesScorer = Schema.Struct({
  mode: Score.Mode.annotateKey({
    description: Described.oneOf("How the replies' scores combine. Default \"mean\". One of:", Score.Mode)
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("mean")))
}).annotate({ identifier: "RepliesScorer" })

const TrajectoryJudgeContext = Schema.Struct({ maxChars: maxCharsField, tools: toolsShownField }).annotate({
  identifier: "TrajectoryJudgeContext"
})

const ReasoningEffort = Schema.NullOr(Effort.Effort).annotateKey({
  description: `How hard its model reasons before each verdict: ${Described.listed(Effort.Effort.literals, "or")}. ` +
    "A reasoning model's reasoning is billed as output, and can be most of a judge call's cost, so a lower effort " +
    "costs less. The model must take a reasoning effort: saving the config refuses one it doesn't, and not every " +
    "model takes every level. Default null: the model's own default."
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))

export const TrajectoryJudge = Schema.Struct({
  model: ModelId.annotateKey({ description: "The catalog model that judges." }),
  reasoningEffort: ReasoningEffort,
  maxPoints: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotateKey({
    description: "Traces with more completion points than this are skipped, and recorded as skipped. Default null: " +
      "no limit."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  guidance: Schema.NullOr(ScorerConfig.Guidance).annotateKey({
    description: "Your instructions for this workload, added to the judge's prompt. The judge is shown the subject's " +
      "step at each point beside the baseline's, and asks whether the subject could have stood in for the baseline " +
      "across the session, the baseline's steps being one acceptable route, not the only one. So say which " +
      "differences from the baseline matter here, and which are fine. Where your instructions are more specific " +
      "than the prompt's own, the judge follows yours. Default null: none."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  context: TrajectoryJudgeContext.annotateKey({
    description: "How much of each message, and which tools' definitions, its prompt shows. Default {}: each key at " +
      "its default."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  askTwice: askTwiceField
}).annotate({ identifier: "TrajectoryJudge" })

export type TrajectoryJudge = typeof TrajectoryJudge.Type

const whenNone = {
  pass: { score: Score.Score.make(1), meaning: "the trace scores 1" },
  fail: { score: Score.Score.make(0), meaning: "the trace scores 0" }
}

const WhenNone = Schema.Literals(Record.keys(whenNone))

export type WhenNone = typeof WhenNone.Type

export const whenNoneScore = (when: WhenNone): Score.Score => whenNone[when].score

const combining = (scores: string, none: string) => ({
  mode: Score.Mode.annotateKey({
    description: Described.oneOf(`How ${scores} combine. Default "all-pass". One of:`, Score.Mode)
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("all-pass"))),
  whenNone: Schema.NullOr(WhenNone).annotateKey({
    description: `What it scores in a trace where ${none}. Default null: no score, so the trace is left out of the ` +
      "check's rate, and counted apart. Or:\n" +
      Described.values(Described.literals(Record.map(whenNone, ({ meaning }) => meaning)))
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))
})

const form = <Tag extends "of" | "calls">(tag: Tag) =>
  Schema.tag(tag).annotateKey({
    description: `Leave it out: the check's form, "${tag}", which its \`${tag}\` key says.`
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(tag), { encodingStrategy: "omit" }))

const ScorerCheck = Schema.Struct({
  _tag: form("of"),
  of: ScorerName.annotateKey({
    description: "The reply scorer whose scores it combines, by the name it records them under: a `fromBaseline` " +
      "reward, metric or judge, a criteria group, or a criterion (`<group>/<criterion>`)."
  }),
  ...combining(
    "its scores at the trace's points",
    "`of` scored at none of the points replied at, its `turns` leaving each out or each criterion answering n/a"
  )
}).annotate({ identifier: "ReplayEnvScorerCheck" })

const CallsCheck = Schema.Struct({
  _tag: form("calls"),
  calls: Schema.NonEmptyArray(Tool.Name).check(Schema.isUnique()).annotateKey({
    description: "The tools, by name, each one a task in the taskset calls. At each point where production called " +
      "one of them, it scores 1 when the reply calls one of them too, and 0 when it doesn't. A point where " +
      "production called none is left out."
  }),
  ...combining("its scores at those points", "production called none of `calls` at the points replied at")
}).annotate({ identifier: "ReplayEnvCallsCheck" })

export const Check = Schema.Union([ScorerCheck, CallsCheck]).annotate({
  identifier: "ReplayEnvCheck",
  mixedForms: "A check has `of` or `calls`, not both: split it into two checks"
})

export type Check = typeof Check.Type

const traceScorers = {
  replies: Schema.NullOr(RepliesScorer).annotateKey({
    description: "The trace's replies' scores, combined into one by `mode`. Default null: it doesn't run."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  trajectory: Schema.NullOr(TrajectoryJudge).annotateKey({
    description: "One judge call over the whole recorded session, with the subject's reply at each completion point " +
      "beside the baseline's: does it hold up as a whole? Yes (1) or no (0). It doesn't run for production, whose " +
      "replies are the baseline's. Default null: it doesn't run."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))
}

export const EpisodeScorerConfigs = Schema.Struct({
  ...traceScorers,
  checks: Schema.Record(ScorerName, Check).annotateKey({
    description: "Checks, each scoring the trace once under its name: one reply scorer's scores (`of`) at the " +
      "trace's points, or whether the reply called a tool where production did (`calls`), combined by `mode`. A " +
      "point where it has no score, left out by its `turns` or answered n/a, is left out, so a trace counts once " +
      "however many points the rule applied at. It doesn't run for production when `of` doesn't score " +
      "production's replies, nor does a `calls` check: production's replies are the baseline it compares with. " +
      "Default {}: none."
  }).pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed({})))
}).annotate({ identifier: "EpisodeScorerConfigs" })

export type EpisodeScorerConfigs = typeof EpisodeScorerConfigs.Type

export const EpisodeScores = Schema.Struct(
  {
    replies: Schema.optional(Score.Score),
    trajectory: Schema.optional(Schema.NullOr(Score.Score)),
    checks: Schema.optional(Schema.Record(ScorerName, Schema.NullOr(Score.Score)))
  } satisfies Record<keyof typeof EpisodeScorerConfigs.fields, unknown>
).annotate({ identifier: "EpisodeScores" })

export type EpisodeScores = typeof EpisodeScores.Type

export const Errors = Schema.NonEmptyArray(ModelCall.Error).annotate({ identifier: "TrialErrors" })

const EpisodeScorers = Schema.Struct({
  rewards: EpisodeScorerConfigs.annotateKey({
    description: "Scores that make up the trace's score. With none, the trace scores the mean of its replies' scores."
  }),
  metrics: EpisodeScorerConfigs.annotateKey({
    description: "The same scorers, recorded beside the trace's score without counting toward it. Each scorer runs " +
      "as a reward or as a metric, not both."
  })
}).annotate({ identifier: "EpisodeScorers" })

const Weight = Score.Weight.annotateKey({
  description: "How much it counts beside the others, from 0 to 1000. Default 1."
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed(1)))

const scorerOf = <S extends Schema.Literals<ReadonlyArray<string>>>(set: S) =>
  set.annotateKey({
    description: `Which scorer it is: ${Described.listed(set.literals, "or")}, as listed under the group.`
  })

const RewardScorer = Schema.Struct({
  scorer: scorerOf(ScorerConfig.FunctionName),
  weight: Weight
}).annotate({ identifier: "RewardScorer" })

const MetricScorer = Schema.Struct({ scorer: scorerOf(ScorerConfig.FunctionName) }).annotate({
  identifier: "MetricScorer"
})

const TurnJudge = Schema.Struct({
  scorer: scorerOf(ScorerConfig.JudgeName),
  model: ModelId.annotateKey({ description: "The catalog model that answers it." }),
  reasoningEffort: ReasoningEffort,
  weight: Weight,
  turns: ScorerConfig.TurnFilter.annotateKey({ description: TURNS }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({}))
  ),
  guidance: Schema.NullOr(ScorerConfig.Guidance).annotateKey({
    description: "Your instructions for this workload, added to the judge's prompt. The judge is shown the subject's " +
      "reply beside the baseline's at the same point, the baseline's being one acceptable reply, not the only one. " +
      "So say which differences from the baseline matter here, and which are fine. Where your instructions are more " +
      "specific than the prompt's own, the judge follows yours. Default null: none."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  context: ScorerConfig.JudgeContext.annotateKey({
    description: "How much of the session its prompt shows. Default {}: each key at its default."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  askTwice: askTwiceField
}).annotate({ identifier: "TurnJudge" })

const BaselineScorers = Schema.Struct({
  rewards: Schema.Record(ScorerName, RewardScorer).annotateKey({
    description: Described.oneOf(
      "Scores that count toward the reply's score, each under its name. Each scores 1 or 0, and nothing when " +
        "neither reply calls a tool; text isn't compared. Default {}: none. Each is one of:",
      ScorerConfig.FunctionName
    )
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  metrics: Schema.Record(ScorerName, MetricScorer).annotateKey({
    description: Described.oneOf(
      "Scores recorded beside the reply's score without counting toward it: the same scorers as `rewards`, with no " +
        "weight. Default {}: none. Each is one of:",
      ScorerConfig.FunctionName
    )
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  judges: Schema.Record(ScorerName, TurnJudge).annotateKey({
    description: Described.oneOf(
      "Questions a judge model answers about each reply, yes (1) or no (0), each counting as a reward under its " +
        "name: one judge call per reply it judges. Default {}: none. Each asks one of:",
      ScorerConfig.JudgeName
    )
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({})))
}).annotate({ identifier: "BaselineScorers" })

export const CriteriaGroup = ScorerConfig.CriteriaSettings.mapFields((fields) => ({
  model: ModelId.annotateKey({ description: "The catalog model that grades them." }),
  reasoningEffort: ReasoningEffort,
  weight: Weight,
  ...fields
})).annotate({ identifier: "CriteriaGroup" })

export type CriteriaGroup = typeof CriteriaGroup.Type

export const TasksetHelpers = Schema.Struct({
  fromBaseline: BaselineScorers.annotateKey({
    description: "Scorers that compare the reply with the baseline's: the reply the recorded trace holds at the same " +
      "completion point. They record nothing for production, whose replies are the baseline's. Default {}: none."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  criteria: Schema.Record(ScorerName, CriteriaGroup).annotateKey({
    description: "Groups of criteria a judge model grades each reply against, on the reply's own terms, never " +
      "against the baseline's. Each criterion is answered with one of its choices, which score by their rank, worst " +
      "0 to best 1, or n/a where its `notApplicable` says it doesn't apply, which records no score. Each group " +
      "counts as a reward under its name, scoring the weighted mean of its criteria that applied (null when none " +
      "did). Each criterion's score is also recorded on its own, as `<group>/<criterion>`, not counted toward the " +
      "reply's score. Default {}: none."
  }).pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed({})))
}).annotate({ identifier: "TasksetHelpers" })

export type TasksetHelpers = typeof TasksetHelpers.Type

interface Scorer {
  readonly name: ScorerName
  readonly path: ReadonlyArray<PropertyKey>
  readonly records: "reward" | "metric"
  readonly requirable: boolean
  readonly weight?: number
  readonly movesToMetrics: boolean
  readonly judge?: ScorerName
  readonly asksTwice?: boolean
}

const scorersOf = ({ criteria, fromBaseline }: TasksetHelpers): Array<Scorer> => [
  ...Record.toEntries(fromBaseline.rewards).map(([name, { weight }]): Scorer => ({
    name,
    path: ["taskset", "fromBaseline", "rewards", name],
    records: "reward",
    requirable: true,
    weight,
    movesToMetrics: true
  })),
  ...Record.keys(fromBaseline.metrics).map((name): Scorer => ({
    name,
    path: ["taskset", "fromBaseline", "metrics", name],
    records: "metric",
    requirable: false,
    movesToMetrics: false
  })),
  ...Record.toEntries(fromBaseline.judges).map(([name, { askTwice, weight }]): Scorer => ({
    name,
    path: ["taskset", "fromBaseline", "judges", name],
    records: "reward",
    requirable: true,
    weight,
    movesToMetrics: false,
    judge: name,
    asksTwice: askTwice
  })),
  ...Record.toEntries(criteria).flatMap(([group, judge]): Array<Scorer> => [
    {
      name: group,
      path: ["taskset", "criteria", group],
      records: "reward",
      requirable: true,
      weight: judge.weight,
      movesToMetrics: false,
      judge: group,
      asksTwice: judge.askTwice
    },
    ...judge.criteria.map((criterion, i): Scorer => ({
      name: ScorerConfig.criterionMetric(group, criterion.name),
      path: ["taskset", "criteria", group, "criteria", i, "name"],
      records: "metric",
      requirable: true,
      movesToMetrics: false,
      judge: group
    }))
  ])
]

export const Config = Schema.Struct({
  id: Schema.tag("replay").annotateKey({
    description: "How a run walks each trace. \"replay\" follows the recorded session, and at each completion point " +
      "takes the reply each subject gives there and scores it."
  }),
  points: Points.annotateKey({
    description: "Where in each trace a reply is asked for, its completion points: of the recorded assistant turns " +
      "`tools` matches, by what production called there, the ones `take` picks. A trace with no turn `tools` matches " +
      "replays nothing. A judge's or criteria group's own `turns` narrows where it judges within these."
  }),
  episode: EpisodeScorers.annotateKey({
    description: "The scorers of a whole trace, run once its replies are scored. Each is null where it doesn't run."
  }),
  taskset: TasksetHelpers.annotateKey({ description: "The scorers of each reply, grouped by what they need." }),
  required: Schema.Array(ScorerName).annotateKey({
    description: "Rewards, judges, criteria groups and criteria (`<group>/<criterion>`), by name, that must score 1 " +
      "where they score: a reply where one scores less scores 0, so a critical failure can't hide in a mean. A " +
      "criterion answered n/a doesn't fail it. Default []: none."
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed([])))
}).check(Schema.makeFilter((config) => {
  const issues: Array<Schema.FilterIssue> = []
  const scorers = scorersOf(config.taskset)
  const seen = new Set<ScorerName>()
  const episodeNames: ReadonlyArray<string> = Record.keys(traceScorers)

  for (const { name, path } of scorers) {
    if (seen.has(name)) {
      issues.push({
        path,
        issue: `"${name}" already names another reply scorer; each records its score under its own name`
      })
    }

    if (episodeNames.includes(name)) {
      issues.push({
        path,
        issue: `"${name}" names an \`episode\` scorer: \`replies\` and \`trajectory\` name \`episode\` scorers`
      })
    }

    seen.add(name)
  }

  const requirable = new Set(scorers.flatMap((scorer) => scorer.requirable ? [scorer.name] : []))

  for (const [i, name] of config.required.entries()) {
    if (!requirable.has(name)) {
      issues.push({
        path: ["required", i],
        issue: `"${name}" is not a \`fromBaseline\` reward or judge, a criteria group or a criterion`
      })
    }
  }

  for (const name of Record.keys(traceScorers)) {
    if (config.episode.rewards[name] !== null && config.episode.metrics[name] !== null) {
      issues.push({ path: ["episode", "metrics", name], issue: "an episode scorer is either a reward or a metric" })
    }
  }

  for (const group of ["rewards", "metrics"] as const) {
    for (const [name, check] of Record.toEntries(config.episode[group].checks)) {
      const path = ["episode", group, "checks", name]

      const unknown = Match.valueTags(check, { of: ({ of }) => seen.has(of) ? undefined : of, calls: () => undefined })

      if (unknown !== undefined) {
        issues.push({
          path: [...path, "of"],
          issue: `"${unknown}" is not a \`fromBaseline\` reward, metric or judge, a criteria group or a criterion`
        })
      }

      if (seen.has(name)) {
        issues.push({
          path,
          issue: `"${name}" already names a reply scorer; each records its score under its own name`
        })
      }

      if (episodeNames.includes(name)) {
        issues.push({
          path,
          issue: `"${name}" names an \`episode\` scorer: \`replies\` and \`trajectory\` name \`episode\` scorers`
        })
      }

      if (group === "metrics" && name in config.episode.rewards.checks) {
        issues.push({ path, issue: "a check is either a reward or a metric" })
      }
    }
  }

  const replies = config.episode.rewards.replies !== null || config.episode.metrics.replies !== null

  if (replies && !scorers.some(({ records }) => records === "reward")) {
    issues.push({
      path: ["taskset"],
      issue: "`replies` combines the reply scores, and no `taskset` reward, judge or criteria group is configured"
    })
  }

  return issues
})).annotate({
  identifier: "ReplayEnvConfig",
  description: "A taskset's scoring config: how each of its traces is scored when a run replays it. A run replays " +
    "each trace for each subject: at each completion point (`points`), the subject gives its reply there, which the " +
    "`taskset` scorers score. A model is given the recorded session up to there and writes the next reply; " +
    "production's reply is the one recorded there, the baseline's. Then the trace as a whole is scored (`episode`)."
})

export type Config = typeof Config.Type

export const scorerNames = (config: Config): Array<ScorerName> => scorersOf(config.taskset).map(({ name }) => name)

export const subjectScorers = (
  config: Config,
  subject: { readonly _tag: SubjectKind }
): Array<Pick<Scorer, "name" | "judge" | "asksTwice">> => scorersOf(scorersFor(subject._tag, config.taskset))

export interface ScoredCheck {
  readonly name: ScorerName
  readonly check: Check
  readonly judge: ScorerName | undefined
}

const checksOf = (config: Config, subject: SubjectKind): Array<ScoredCheck> => {
  const scorers = scorersOf(scorersFor(subject, config.taskset))

  return [...Record.toEntries(config.episode.rewards.checks), ...Record.toEntries(config.episode.metrics.checks)]
    .flatMap(([name, check]): Array<ScoredCheck> =>
      Match.valueTags(check, {
        of: ({ of }) => {
          const scorer = scorers.find((each) => each.name === of)

          return scorer === undefined ? [] : [{ name, check, judge: scorer.judge }]
        },
        calls: () => subject === "production" ? [] : [{ name, check, judge: undefined }]
      })
    )
}

export const subjectChecks = (config: Config, subject: { readonly _tag: SubjectKind }): Array<ScoredCheck> =>
  checksOf(config, subject._tag)

export interface EpisodeScorer {
  readonly name: ScorerName
  readonly records: "reward" | "metric"
  readonly scoreIn: (scores: EpisodeScores) => Option.Option<Score.Score>
}

export const episodeScorers = (config: Config): Array<EpisodeScorer> => {
  const { metrics, rewards } = config.episode

  const checks = (records: EpisodeScorer["records"], configs: EpisodeScorerConfigs) =>
    Record.keys(configs.checks).map((name): EpisodeScorer => ({
      name,
      records,
      scoreIn: (scores) => Option.fromNullishOr(scores.checks?.[name])
    }))

  return [
    ...Record.keys(traceScorers).flatMap((name): Array<EpisodeScorer> =>
      rewards[name] === null && metrics[name] === null ? [] : [{
        name: ScorerName.make(name),
        records: rewards[name] === null ? "metric" : "reward",
        scoreIn: (scores) => Option.fromNullishOr(scores[name])
      }]
    ),
    ...checks("reward", rewards),
    ...checks("metric", metrics)
  ]
}

export const uncounted = (
  config: Config
): Array<{ readonly path: ReadonlyArray<PropertyKey>; readonly message: string }> => {
  const { metrics, rewards } = config.episode

  const checked = new Set(
    Record.values(rewards.checks).flatMap((check) => Match.valueTags(check, { of: ({ of }) => [of], calls: () => [] }))
  )

  const all = scorersOf(config.taskset)

  const criteriaOf = (group: ScorerName) => {
    const criteria = all.filter(({ judge, records }) => records === "metric" && judge === group)

    return { criteria, unchecked: criteria.filter(({ name }) => !checked.has(name)) }
  }

  const scorers = all.filter(({ name, records }) => {
    const { criteria, unchecked } = criteriaOf(name)

    return records === "reward" && !checked.has(name) && (criteria.length === 0 || unchecked.length > 0)
  })

  const scoredBy = episodeScorers(config).flatMap(({ name, records }) => records === "reward" ? [name] : [])

  if (scoredBy.length > 0 && rewards.replies === null) {
    const by = `the trace scores only by \`episode.rewards\` (${scoredBy.map((name) => `\`${name}\``).join(", ")})`

    const add = metrics.replies === null
      ? "add `episode.rewards.replies` to count it"
      : "move `replies` from `episode.metrics` to `episode.rewards` to count it"

    return [
      ...scorers.flatMap(({ movesToMetrics, name, path }) => {
        const { criteria, unchecked } = criteriaOf(name)

        return unchecked.length < criteria.length
          ? unchecked.map((criterion) => ({
            path: criterion.path,
            message: `Counts toward the score of its group, \`${name}\`, but ${by}, and no check there combines ` +
              `it; add a check of it, or ${add}.`
          }))
          : [{
            path,
            message: `Counts toward each reply's score, but ${by}; ${add}` +
              (movesToMetrics ? ", or move it to `metrics` to record it." : ".")
          }]
      }),
      ...config.required.map((_, i) => ({
        path: ["required", i],
        message: `Zeroes the score of a reply where it fails, but ${by}; ${add}.`
      }))
    ]
  }

  return scorers.flatMap(({ movesToMetrics, name, path, weight }) =>
    weight === 0 && !config.required.includes(name)
      ? [{
        path,
        message: "Has weight 0, so it counts for nothing in a reply's score; give it a weight to count it" +
          (movesToMetrics ? ", or move it to `metrics` to record it." : ", or name it in `required` to gate on it.")
      }]
      : []
  )
}

export interface JudgeModel {
  readonly judge: ReadonlyArray<string>
  readonly model: ModelId
  readonly reasoningEffort: Effort.Effort | null
}

export const models = (config: Config): Array<JudgeModel> => [
  ...Object.entries(config.taskset.fromBaseline.judges).map(([name, { model, reasoningEffort }]) => ({
    judge: ["taskset", "fromBaseline", "judges", name],
    model,
    reasoningEffort
  })),
  ...Object.entries(config.taskset.criteria).map(([name, { model, reasoningEffort }]) => ({
    judge: ["taskset", "criteria", name],
    model,
    reasoningEffort
  })),
  ...(["rewards", "metrics"] as const).flatMap((group) => {
    const judge = config.episode[group].trajectory

    return judge === null
      ? []
      : [{ judge: ["episode", group, "trajectory"], model: judge.model, reasoningEffort: judge.reasoningEffort }]
  })
]

const filtersOf = (
  config: Config
): Array<
  { readonly name: ScorerName; readonly path: ReadonlyArray<PropertyKey>; readonly turns: ScorerConfig.TurnFilter }
> => [
  ...Record.toEntries(config.taskset.fromBaseline.judges).map(([name, { turns }]) => ({
    name,
    path: ["taskset", "fromBaseline", "judges", name, "turns"],
    turns
  })),
  ...Record.toEntries(config.taskset.criteria).map(([name, { turns }]) => ({
    name,
    path: ["taskset", "criteria", name, "turns"],
    turns
  }))
]

export interface NamedTool {
  readonly path: ReadonlyArray<PropertyKey>
  readonly tool: Tool.Name
  readonly on: ScorerConfig.TurnFilter["on"]
}

interface CallsCheckAt {
  readonly path: ReadonlyArray<PropertyKey>
  readonly calls: ReadonlyArray<Tool.Name>
  readonly records: "rewards" | "metrics"
}

const callsChecksOf = (config: Config): Array<CallsCheckAt> =>
  (["rewards", "metrics"] as const).flatMap((records) =>
    Record.toEntries(config.episode[records].checks).flatMap(([name, check]) =>
      Match.valueTags(check, {
        of: () => [],
        calls: (
          { calls }
        ): Array<CallsCheckAt> => [{ path: ["episode", records, "checks", name, "calls"], calls, records }]
      })
    )
  )

export const tools = (config: Config): Array<NamedTool> => {
  const named = (path: ReadonlyArray<PropertyKey>, on: NamedTool["on"], names: TurnMatch.TurnMatch["tools"]) =>
    names === null || Predicate.isString(names)
      ? []
      : names.map((tool, i) => ({ path: [...path, "tools", i], tool, on }))

  return [
    ...named(["points"], "baseline", config.points.tools),
    ...filtersOf(config).flatMap(({ path, turns }) => named(path, turns.on, turns.tools)),
    ...callsChecksOf(config).flatMap(({ calls, path }) =>
      calls.map((tool, i): NamedTool => ({ path: [...path, i], tool, on: "baseline" }))
    )
  ]
}

const narrows = ({ tools: asked }: TurnMatch.TurnMatch, { tools: source }: TurnMatch.TurnMatch): boolean => {
  if (source === null) return true

  if (asked === null) return false

  if (Predicate.isString(source)) return asked === source || (source === "any" && !Predicate.isString(asked))

  return !Predicate.isString(asked) && asked.every((name) => source.includes(name))
}

const takeCovers = (source: Points["take"], asked: Points["take"]): boolean => {
  if (source === "all" || asked === "last") return true

  if (source === "last" || asked === "all") return false

  return asked.k <= source.k
}

export const covers = (source: Points, asked: Points): boolean =>
  narrows(asked, source) &&
  (source.take === "all" || (narrows(source, asked) && takeCovers(source.take, asked.take)))

const calling = (matched: keyof typeof called | Arr.NonEmptyReadonlyArray<Tool.Name>): string => {
  if (Predicate.isString(matched)) return called[matched].calls

  const names = matched.map((name) => `\`${name}\``)

  return `calls ${names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`}`
}

export const unreachable = (
  config: Config
): Array<{ readonly path: ReadonlyArray<PropertyKey>; readonly message: string }> => {
  const selected = config.points.tools

  if (selected === null) return []

  const replayed = `\`points.tools\` replays only turns where production ${calling(selected)}`

  return filtersOf(config).flatMap(({ path, turns }) => {
    const judged = turns.tools

    if (judged === null) return []

    const exclusive = (selected === "none") !== (judged === "none")

    const apart = !Predicate.isString(selected) && !Predicate.isString(judged) &&
      !judged.some((name) => selected.includes(name))

    const instead = `set \`on: reply\` to judge where the subject's reply ${calling(judged)}.`

    if (turns.on === "reply") {
      return (exclusive || apart) && judged !== "none"
        ? [{
          path: [...path, "tools"],
          message: `Rarely runs: on \`reply\` this judges only a reply that ${calling(judged)} at a turn where ` +
            `production ${calling(selected)}, the only turns \`points.tools\` replays. Change this group's \`tools\` ` +
            "or `points.tools` if it should judge more."
        }]
        : []
    }

    if (exclusive) {
      return [{
        path: [...path, "tools"],
        message: `Can't run: ${replayed}, and on \`baseline\` this judges only turns where production ${
          calling(judged)
        }. Change one of them, or ${instead}`
      }]
    }

    if (apart) {
      return [{
        path: [...path, "tools"],
        message: `Can't run unless production calls one of each at one turn: ${replayed}, and on \`baseline\` this ` +
          `judges only turns where production ${calling(judged)}. Add these tools to \`points.tools\`, or ${instead}`
      }]
    }

    return turns.final === null && narrows({ tools: selected }, turns)
      ? [{
        path,
        message:
          `Narrows nothing: ${replayed}, and on \`baseline\` this matches every one of them. Leave \`turns\` out.`
      }]
      : []
  })
}

export const ungraded = (
  config: Config
): Array<{ readonly path: ReadonlyArray<PropertyKey>; readonly message: string }> => {
  const callsChecks = callsChecksOf(config)
  const scorers = scorersOf(config.taskset)
  const selected = config.points.tools
  const turnsOf = new Map(filtersOf(config).map(({ name, turns }) => [name, turns]))

  return (["rewards", "metrics"] as const).flatMap((records) =>
    Record.toEntries(config.episode[records].checks).flatMap(([name, check]) => {
      const of = Match.valueTags(check, { of: ({ of }) => of, calls: () => undefined })

      if (of === undefined || check.whenNone === "fail") return []

      const judge = scorers.find((scorer) => scorer.name === of)?.judge
      const turns = judge === undefined ? undefined : turnsOf.get(judge)

      if (turns?.on !== "reply" || turns.tools === null || Predicate.isString(turns.tools)) return []

      const judged = turns.tools

      const named = new Set(
        callsChecks.flatMap(({ calls, records: by }) =>
          (records === "metrics" || by === "rewards") && calls.every((tool) => judged.includes(tool)) ? calls : []
        )
      )

      const replayed = selected !== null && !Predicate.isString(selected) && selected.every((tool) => named.has(tool))
      const missing = judged.filter((tool) => !named.has(tool))

      return !replayed && Arr.isArrayNonEmpty(missing)
        ? [{
          path: ["episode", records, "checks", name],
          message: `Scores only a reply that ${calling(judged)} (\`${judge}\`'s \`turns\`), so a subject ` +
            `that never makes the call ${check.whenNone === "pass" ? "passes" : "has no score"} here. Add a ` +
            `\`calls\` check of ${missing.map((tool) => `\`${tool}\``).join(", ")} under \`episode.${records}\`, ` +
            "which fails a reply that skips the call where production made it, or set `whenNone: \"fail\"` if every " +
            "trace must make it."
        }]
        : []
    })
  )
}

const NEGATION =
  /\b(?:(?<fixed>no\s+(?:more|less|fewer|longer)\s+than|whether\s+or\s+not|not\s+only|(?:why|if)\s+not|not\s+(?:counting|including))|no|not|cannot|never|nothing|nobody|nowhere|none|neither|nor|without|\w+n['’]t)\b/gi

const CONDITION = /(?:^|[,;])\s*(?:(?:and|but|or)\s+)?(?:if|when|whenever|where|unless|once|before|after)\b[^,;]*,/gi

export const negated = (
  config: Config
): Array<{ readonly path: ReadonlyArray<PropertyKey>; readonly message: string }> =>
  Record.toEntries(config.taskset.criteria).flatMap(([group, { criteria }]) =>
    criteria.flatMap(({ choices, meanings, text }, i) => {
      const answers = new Set(choices.map((choice) => choice.toLowerCase()))
      const explained = choices.every((choice) => Record.has(meanings, choice))

      const conditions = [...text.matchAll(CONDITION)].map((condition) => ({
        start: condition.index,
        end: condition.index + condition[0].length
      }))

      const negation = [...text.matchAll(NEGATION)].find(({ groups, index }) =>
        groups?.fixed === undefined && !conditions.some(({ end, start }) => index >= start && index < end)
      )

      if (negation === undefined || explained || choices.length !== 2 || !answers.has("no") || !answers.has("yes")) {
        return []
      }

      const phrase = text.slice(negation.index).replace(/[,;.:?!](?=\s|$).*$/s, "").trim().split(/\s+/)
        .slice(0, 6).join(" ")

      return [{
        path: ["taskset", "criteria", group, "criteria", i, "text"],
        message: `This looks like a rule against something ("${phrase}") answered no or yes. Judges, smaller ones ` +
          `especially, often answer such a rule the wrong way round: "no" because the reply doesn't do what it rules ` +
          "out. If it is one, word it as what a good reply does, name its choices for what the reply did, worst " +
          "first (for example `choices: [shows_ids, no_ids]`), or say in `meanings` what each choice means, so each " +
          "answer says what it means."
      }]
    })
  )

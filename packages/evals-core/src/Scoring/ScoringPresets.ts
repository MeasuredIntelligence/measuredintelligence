import { Data, Match, Option, Record, Result, Schema } from "effect"
import { type ModelId, ScorerName } from "../Ids.ts"
import * as Criterion from "../Verifiers/Criterion.ts"
import type * as ReplayConfig from "./ReplayConfig.ts"
import * as ScorerConfig from "./ScorerConfig.ts"

const SAME_CALL = ScorerName.make("same_call")

const NO = Criterion.Choice.make("no")

const YES = Criterion.Choice.make("yes")

type Preset = Data.TaggedEnum<{
  Judged: { readonly use: string; readonly config: (judge: ModelId) => ReplayConfig.Config }
  Unjudged: { readonly use: string; readonly config: ReplayConfig.Config }
}>

const { Judged, Unjudged } = Data.taggedEnum<Preset>()

const presets = {
  balanced: Judged({
    use: "Compare turn by turn with the baseline, where each step counts on its own (a conversation where someone " +
      "reads each reply) and a reply may differ in wording or approach and still be right: a judge decides at each " +
      "scored point, a judge call per point.",
    config: (judge) => ({
      id: "replay",
      points: { tools: null, take: { type: "sample", k: 8 } },
      taskset: {
        fromBaseline: {
          rewards: {},
          metrics: { [SAME_CALL]: { scorer: "match" } },
          judges: {
            [ScorerName.make("good_step")]: {
              scorer: "sensible_step",
              model: judge,
              reasoningEffort: null,
              weight: 1,
              turns: { tools: null, final: false, on: "reply" },
              guidance: null,
              context: { messages: 20, maxChars: 8000, tools: "called" },
              askTwice: false
            },
            [ScorerName.make("right_answer")]: {
              scorer: "equivalence",
              model: judge,
              reasoningEffort: null,
              weight: 1,
              turns: { tools: null, final: true, on: "reply" },
              guidance: null,
              context: { messages: 20, maxChars: 8000, tools: "called" },
              askTwice: false
            }
          }
        },
        criteria: {}
      },
      episode: {
        rewards: { replies: null, trajectory: null, checks: {} },
        metrics: { replies: { mode: "mean" }, trajectory: null, checks: {} }
      },
      required: []
    })
  }),
  criteria: Judged({
    use:
      "Grade what a good reply must do, in your own words, whatever the baseline did, where the baseline got these " +
      "sessions wrong or there's no one right outcome to match: a judge call per criterion per scored point. " +
      "Replace its two example criteria with your own; they can join any other preset too.",
    config: (judge) => ({
      id: "replay",
      points: { tools: null, take: { type: "sample", k: 8 } },
      taskset: {
        fromBaseline: { rewards: {}, metrics: {}, judges: {} },
        criteria: {
          [ScorerName.make("basics")]: {
            model: judge,
            reasoningEffort: null,
            weight: 1,
            turns: { tools: null, final: null, on: "reply" },
            context: { messages: 20, maxChars: 8000, tools: "called" },
            perCall: 1,
            criteria: [
              {
                name: ScorerName.make("follows_instructions"),
                text: Criterion.Text.make(
                  "The reply follows the system prompt's instructions that apply at this point."
                ),
                weight: 1,
                choices: [NO, YES],
                meanings: {
                  [NO]: ScorerConfig.ChoiceMeaning.make(
                    "It breaks an instruction of the system prompt that applies here."
                  )
                },
                notApplicable: ScorerConfig.NotApplicable.make(
                  "No instruction of the system prompt applies at this point."
                )
              },
              {
                name: ScorerName.make("no_invented_facts"),
                text: Criterion.Text.make("The reply states as fact only what the session before it supports."),
                weight: 1,
                choices: [NO, YES],
                meanings: {
                  [NO]: ScorerConfig.ChoiceMeaning.make(
                    "It states something as fact that nothing in the session supports."
                  )
                },
                notApplicable: ScorerConfig.NotApplicable.make("The reply states no fact.")
              }
            ],
            askTwice: false
          }
        }
      },
      episode: {
        rewards: { replies: null, trajectory: null, checks: {} },
        metrics: { replies: null, trajectory: null, checks: {} }
      },
      required: []
    })
  }),
  trajectory: Judged({
    use: "Long, open-ended tasks (multi-step retrieval or research, or an agent that looks things up and then acts " +
      "on them, such as one that works tickets or writes records on a schedule) where many paths are valid and their " +
      "order varies from run to run, so comparing each turn with the baseline would mark good runs wrong. One judge call " +
      "per trace and subject asks whether the subject would have handled the whole session. Each of the subject's " +
      "replies starts from the recorded history: the subject never runs a session of its own.",
    config: (judge) => ({
      id: "replay",
      points: { tools: null, take: { type: "sample", k: 8 } },
      taskset: {
        fromBaseline: { rewards: {}, metrics: {}, judges: {} },
        criteria: {}
      },
      episode: {
        rewards: {
          replies: null,
          trajectory: {
            model: judge,
            reasoningEffort: null,
            maxPoints: null,
            guidance: null,
            context: { maxChars: 8000, tools: "called" },
            askTwice: false
          },
          checks: {}
        },
        metrics: { replies: null, trajectory: null, checks: {} }
      },
      required: []
    })
  }),
  strict: Unjudged({
    use: "A workflow whose tool calls must be the baseline's, where every trace of the kind makes the same calls " +
      "with arguments that follow from the request: at each point where either calls a tool, the " +
      "reply must make the same calls with the same arguments, in any order (`match_ordered` checks the order), " +
      "and a trace passes only when every reply does. No judge calls.",
    config: {
      id: "replay",
      points: { tools: null, take: "all" },
      taskset: {
        fromBaseline: {
          rewards: { [SAME_CALL]: { scorer: "match", weight: 1 } },
          metrics: {},
          judges: {}
        },
        criteria: {}
      },
      episode: {
        rewards: { replies: { mode: "all-pass" }, trajectory: null, checks: {} },
        metrics: { replies: null, trajectory: null, checks: {} }
      },
      required: [SAME_CALL]
    }
  })
}

export const Name = Schema.Literals(Record.keys(presets)).annotate({ identifier: "ScoringPresetName" })

export type Name = typeof Name.Type

export const Summary = Schema.Struct({
  name: Name,
  use: Schema.String,
  judge: Schema.Boolean
}).annotate({ identifier: "ScoringPresetSummary" })

export type Summary = typeof Summary.Type

export const summaries: ReadonlyArray<Summary> = Record.toEntries(presets).map(([name, preset]) => ({
  name,
  use: preset.use,
  judge: Match.valueTags(preset, { Judged: () => true, Unjudged: () => false })
}))

export class JudgeRequired extends Schema.TaggedError<JudgeRequired>()("ScoringPresetJudgeRequired", {
  preset: Name
}) {}

export class TakesNoJudge extends Schema.TaggedError<TakesNoJudge>()("ScoringPresetTakesNoJudge", {
  preset: Name
}) {}

export const config = (
  name: Name,
  judge: Option.Option<ModelId>
): Result.Result<ReplayConfig.Config, JudgeRequired | TakesNoJudge> =>
  Match.valueTags(presets[name], {
    Judged: (preset) =>
      Option.match(judge, {
        onNone: () => Result.fail(new JudgeRequired({ preset: name })),
        onSome: (model) => Result.succeed(preset.config(model))
      }),
    Unjudged: (preset) =>
      Option.isNone(judge) ? Result.succeed(preset.config) : Result.fail(new TakesNoJudge({ preset: name }))
  })

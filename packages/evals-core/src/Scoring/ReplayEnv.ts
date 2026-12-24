import { Array as Arr, Cause, Effect, Match, Option, Predicate, Record, Result, Schema } from "effect"
import { SecureRandom } from "effect/crypto"
import { type Bytes, type JudgeCallId, ModelId, NodeId, type RunId, ScorerName, TraceId } from "../Ids.ts"
import * as AnswerCheck from "../Inference/AnswerCheck.ts"
import * as ClientRequest from "../Inference/ClientRequest.ts"
import * as ModelClient from "../Inference/ModelClient.ts"
import * as Settings from "../Inference/Settings.ts"
import * as Digest from "../internal/digest.ts"
import { scorersFor, type SubjectKind } from "../internal/scoringFields.ts"
import type * as TaskKey from "../Trace/TaskKey.ts"
import * as TraceBodies from "../Trace/TraceBodies.ts"
import type * as Episode from "../Verifiers/Episode.ts"
import * as Graph from "../Verifiers/Graph.ts"
import * as JudgeCall from "../Verifiers/JudgeCall.ts"
import * as JudgeConfig from "../Verifiers/JudgeConfig.ts"
import * as Message from "../Verifiers/Message.ts"
import * as ModelCall from "../Verifiers/ModelCall.ts"
import type * as Sampling from "../Verifiers/Sampling.ts"
import type * as TaskConfig from "../Verifiers/TaskConfig.ts"
import type * as TaskData from "../Verifiers/TaskData.ts"
import type * as Tool from "../Verifiers/Tool.ts"
import type * as Trace from "../Verifiers/Trace.ts"
import * as Verifiers from "../Verifiers/Verifiers.ts"
import * as Wire from "../Wire.ts"
import {
  type Check,
  type Config,
  episodeScorers,
  EpisodeScores,
  Errors,
  subjectChecks,
  type TasksetHelpers,
  type TrajectoryJudge,
  whenNoneScore
} from "./ReplayConfig.ts"
import * as ReplayTask from "./ReplayTask.ts"
import * as Score from "./Score.ts"
import * as Scorers from "./Scorers.ts"
import * as Trajectory from "./Trajectory.ts"
import * as TrialSink from "./TrialSink.ts"

export type { SubjectKind } from "../internal/scoringFields.ts"

export * from "./ReplayConfig.ts"

const samplingOf = (effort: Settings.Effort | null): Option.Option<Sampling.Sampling> =>
  effort === null ? Option.none() : Option.some({ reasoning_effort: effort })

const CRITERIA: Scorers.JudgeId = "criteria"

export const taskConfig = (
  { criteria, fromBaseline: { judges, metrics, rewards } }: TasksetHelpers
): TaskConfig.TaskConfig => ({
  rewards: Record.map(rewards, ({ scorer, weight }) => ({ fn: scorer, weight })),
  metrics: Record.map(metrics, ({ scorer }) => ({ fn: scorer })),
  judges: [
    ...Object.entries(judges).map(([name, judge]) =>
      Wire.compact<JudgeConfig.JudgeConfig>({
        id: judge.scorer,
        name,
        model: judge.model,
        sampling: Option.getOrUndefined(samplingOf(judge.reasoningEffort)),
        weight: judge.weight,
        turns: judge.turns,
        guidance: judge.guidance,
        context: judge.context,
        askTwice: judge.askTwice
      })
    ),
    ...Object.entries(criteria).map(([name, group]) =>
      Wire.compact<JudgeConfig.JudgeConfig>({
        id: CRITERIA,
        name,
        model: group.model,
        sampling: Option.getOrUndefined(samplingOf(group.reasoningEffort)),
        weight: group.weight,
        turns: group.turns,
        context: group.context,
        perCall: group.perCall,
        criteria: group.criteria,
        askTwice: group.askTwice
      })
    )
  ]
})

const decodeTurns = Schema.decodeUnknownSync(Schema.Struct({ turns: Scorers.TurnFilter }))

export const judgesAt = (
  config: TaskConfig.TaskConfig,
  at: { readonly baseline: Message.Assistant; readonly reply: Message.Assistant; readonly final: boolean }
): TaskConfig.TaskConfig => ({
  ...config,
  judges: (config.judges ?? []).filter((judge) =>
    takesPoint(decodeTurns(judge).turns, {
      final: at.final,
      baseline: calledBy(at.baseline),
      reply: calledBy(at.reply)
    }) === true
  )
})

const calledBy = (message: Message.Assistant): ReadonlyArray<Tool.Name> =>
  (message.tool_calls ?? []).map(({ name }) => name)

const takesPoint = (
  turns: Scorers.TurnFilter,
  at: {
    readonly final: boolean
    readonly baseline: ReadonlyArray<Tool.Name>
    readonly reply: ReadonlyArray<Tool.Name> | undefined
  }
): boolean | "byReply" => {
  if (turns.final !== null && turns.final !== at.final) return false

  const called = at[turns.on]

  if (called === undefined) return turns.tools === null || "byReply"

  return ReplayTask.matchesCalled(turns, called)
}

const judgeNames = (config: TaskConfig.TaskConfig): Array<ScorerName> =>
  (config.judges ?? []).flatMap((judge) => Option.toArray(JudgeConfig.key(judge)))

const skippedBy = (config: TaskConfig.TaskConfig, kept: TaskConfig.TaskConfig): Array<ScorerName> => {
  const judging = new Set(judgeNames(kept))

  return judgeNames(config).filter((name) => !judging.has(name))
}

const withScopedOutAsNull = (config: TaskConfig.TaskConfig, scores: Verifiers.Scores): Verifiers.Scores => {
  const unscored = Scorers.seeded(config)

  return {
    ...scores,
    rewards: { ...unscored.rewards, ...scores.rewards },
    metrics: { ...unscored.metrics, ...scores.metrics }
  }
}

const Attempt = Schema.Struct({
  point: ReplayTask.CompletionPoint,
  trace: TraceId,
  scores: Verifiers.Scores,
  notSent: Schema.optional(Schema.NonEmptyArray(ReplayTask.NotSent)),
  skipped: Schema.optional(Schema.Array(ScorerName)),
  placement: Schema.optional(ReplayTask.Placement),
  checked: Schema.optional(AnswerCheck.Checked)
}).annotate({ identifier: "ReplayEnvAttempt" })

export type Attempt = typeof Attempt.Type

export const Outcome = Schema.Struct({
  attempts: Schema.Array(Attempt),
  scores: EpisodeScores,
  firstDivergence: Schema.NullOr(ReplayTask.MessageIndex),
  unreplied: Schema.optional(Schema.NonEmptyArray(ReplayTask.MessageIndex)),
  refused: Schema.optional(Schema.NonEmptyArray(ReplayTask.MessageIndex)),
  errors: Schema.optional(Errors),
  judgeCalls: Schema.optional(Verifiers.JudgeCalls)
}).annotate({ identifier: "ReplayEnvOutcome" })

export type Outcome = typeof Outcome.Type

export const fails = ({ errors, refused }: Pick<Outcome, "errors" | "refused">): boolean =>
  Option.isSome(Option.fromUndefinedOr(errors)) && Option.isNone(Option.fromUndefinedOr(refused))

export const replayedNothing = ({ attempts, errors, unreplied }: Outcome): boolean =>
  attempts.length === 0 && unreplied === undefined && errors === undefined

export const attemptScores = (
  config: Config,
  attempts: ReadonlyArray<Attempt>
): Array<{ readonly point: ReplayTask.CompletionPoint; readonly score: Score.Score }> =>
  attempts.flatMap(({ point, scores }) => {
    const score = Score.attempt(scores, config.required)

    return score === null ? [] : [{ point, score }]
  })

export const scoreOf = ({ metrics, rewards }: Verifiers.Scores, name: ScorerName): Option.Option<number> =>
  Option.fromNullishOr(rewards[name]?.score ?? metrics[name])

export interface Completed {
  readonly attempt: Attempt
  readonly reply: Message.Assistant
}

const checkScore = (check: Check, task: ReplayTask.Data, completed: ReadonlyArray<Completed>): Score.Score | null => {
  const scored = completed.flatMap(({ attempt, reply }) =>
    Match.valueTags(check, {
      of: ({ of }) => {
        return Option.toArray(Option.map(scoreOf(attempt.scores, of), Score.Score.make))
      },
      calls: ({ calls }) => {
        const called = { tools: calls }

        return ReplayTask.matches(called, ReplayTask.referenceAt(task, attempt.point.index))
          ? [Score.Score.make(ReplayTask.matches(called, reply) ? 1 : 0)]
          : []
      }
    })
  )

  return Score.episode(scored, check.mode) ??
    (check.whenNone === null || completed.length === 0 ? null : whenNoneScore(check.whenNone))
}

export const episode = (
  config: Config,
  task: ReplayTask.Data,
  completed: ReadonlyArray<Completed>,
  subject: SubjectKind
): Pick<Outcome, "scores" | "firstDivergence"> => {
  const scored = attemptScores(config, completed.map(({ attempt }) => attempt))

  const replies = config.episode.rewards.replies ?? config.episode.metrics.replies
  const checks = subjectChecks(config, { _tag: subject })

  return {
    scores: Wire.compact<Outcome["scores"]>({
      replies: replies === null
        ? undefined
        : Score.episode(scored.map(({ score }) => score), replies.mode) ?? undefined,
      checks: Arr.isArrayNonEmpty(checks)
        ? Record.fromEntries(checks.map(({ check, name }) => [name, checkScore(check, task, completed)]))
        : undefined
    }),
    firstDivergence: scored.find(({ score }) => score < 1)?.point.index ?? null
  }
}

export type Failure =
  | ClientRequest.ProduceError
  | Verifiers.VerifierError
  | TraceBodies.BodyError
  | TrialSink.SinkError

export const toError = (failure: Failure): ModelCall.Error =>
  Match.valueTags(failure, {
    ProduceError: ({ reason, model, rejection }): ModelCall.Error =>
      rejection === undefined
        ? { type: "ProduceError", message: `${reason}: ${model}` }
        : {
          type: "ProduceError",
          message: [
            `${reason}: ${model}: ${`${rejection.status} ${rejection.error.message}`.trim()}`,
            rejection.retryAfter === undefined ? "" : ` (retry after ${rejection.retryAfter}s)`
          ].join(""),
          status_code: rejection.status
        },
    VerifierError: ({ reason, scorer }) => ({ type: "VerifierError", message: `${reason}: ${scorer}` }),
    TraceBodyError: ({ reason }) => ({ type: "TraceBodyError", message: reason }),
    TrialSinkError: ({ reason }) => ({ type: "TrialSinkError", message: reason })
  })

export const defectError = (cause: Cause.Cause<never>): ModelCall.Error => {
  const defect = Cause.squash(cause)

  return {
    type: "Defect",
    message: Predicate.isError(defect) ? defect.message || defect.name : Predicate.isString(defect) ? defect : "unknown"
  }
}

const SAMPLE = "Sample"

const sampled = (
  key: TaskKey.TaskKey,
  candidates: ReadonlyArray<ReplayTask.AssistantTurn>,
  k: number
): ReadonlyArray<ReplayTask.AssistantTurn> => {
  if (candidates.length <= k + 2) return candidates

  const middle = candidates.slice(1, -1)
    .map((turn) => ({ turn, digest: Digest.ofFields([SAMPLE, key, String(turn.index)]) }))
    .toSorted((a, b) => (a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0))
    .slice(0, k)
    .map(({ turn }) => turn)
    .toSorted((a, b) => a.index - b.index)

  return [candidates[0]!, ...middle, candidates.at(-1)!]
}

const picked = (
  config: Config,
  key: TaskKey.TaskKey,
  turns: ReadonlyArray<ReplayTask.AssistantTurn>
): ReadonlyArray<ReplayTask.AssistantTurn> => {
  const candidates = turns.filter(({ tools }) => ReplayTask.matchesCalled(config.points, tools))
  const take = config.points.take

  return Predicate.isString(take)
    ? {
      all: () => candidates,
      last: () => candidates.slice(-1)
    }[take]()
    : sampled(key, candidates, take.k)
}

export const points = (config: Config, task: ReplayTask.Data): Array<ReplayTask.CompletionPoint> => {
  const turns = task.messages.flatMap((message, index) =>
    message.role === "assistant"
      ? [{ index: ReplayTask.MessageIndex.make(index), tools: (message.tool_calls ?? []).map(({ name }) => name) }]
      : []
  )

  return picked(config, task.key, turns).map(({ index }) => ReplayTask.pointAt(task, index))
}

export const judgeCalls = (
  config: Config,
  subject: SubjectKind,
  task: { readonly key: TaskKey.TaskKey; readonly turns: ReadonlyArray<ReplayTask.AssistantTurn> }
) => {
  const { criteria, fromBaseline } = scorersFor(subject, config.taskset)

  const asked = (questions: number, askTwice: boolean) =>
    askTwice ? { certain: 2 * questions, byReplies: questions } : { certain: questions, byReplies: 0 }

  const judges = [
    ...Record.values(fromBaseline.judges).map(({ askTwice, turns }) => ({ turns, calls: asked(1, askTwice) })),
    ...Record.values(criteria).map((group) => ({
      turns: group.turns,
      calls: asked(Math.ceil(group.criteria.length / (group.perCall ?? group.criteria.length)), group.askTwice)
    }))
  ]

  const last = task.turns.at(-1)?.index
  const points = picked(config, task.key, task.turns)

  const atPoints = points.flatMap(({ index, tools }) =>
    judges.flatMap(({ calls, turns }) => {
      const takes = takesPoint(turns, {
        final: index === last,
        baseline: tools,
        reply: subject === "production" ? tools : undefined
      })

      if (takes === false) return []

      return [takes === true ? calls : { certain: 0, byReplies: calls.certain + calls.byReplies }]
    })
  )

  const trajectory = config.episode.rewards.trajectory ?? config.episode.metrics.trajectory

  const judgesTrajectory = subject === "candidate" && trajectory !== null && points.length > 0 &&
    (trajectory.maxPoints === null || points.length <= trajectory.maxPoints)

  const all = judgesTrajectory ? [...atPoints, asked(1, trajectory.askTwice)] : atPoints

  return {
    certain: all.reduce((sum, { certain }) => sum + certain, 0),
    byReplies: all.reduce((sum, { byReplies }) => sum + byReplies, 0)
  }
}

export interface Ran {
  readonly outcome: Outcome
  readonly failures: ReadonlyArray<Failure>
}

export const pointConcurrency = (pathBytes: Bytes): number => {
  if (pathBytes < 200_000) return 4

  if (pathBytes < 1_000_000) return 2

  return 1
}

const SavedReply = Schema.Struct({
  trace: TraceId,
  call: ModelCall.ModelCall,
  reply: Schema.optional(Message.Assistant)
}).annotate({ identifier: "ReplayEnvSavedReply" })

type SavedReply = typeof SavedReply.Type

export const Replier = Schema.TaggedUnion({
  production: {},
  candidate: { model: ModelId, prompt: Schema.optional(ReplayTask.PromptText) },
  saved: { outcome: Outcome, replies: Schema.Array(SavedReply) }
}).annotate({ identifier: "ReplayEnvReplier" })

export type Replier = typeof Replier.Type

interface Replied {
  readonly trace: Trace.Trace & { readonly id: TraceId }
  readonly reply: Message.Assistant
  readonly notSent?: Attempt["notSent"]
  readonly placement?: Attempt["placement"]
  readonly checked?: Attempt["checked"]
}

interface PointFailure {
  readonly failure: Failure
  readonly refused: boolean
}

const attemptTrace = (
  id: TraceId,
  row: TaskData.TaskData,
  prompt: ClientRequest.Prompt,
  completion: ClientRequest.Completion
): Trace.Trace & { readonly id: TraceId } => {
  const { messages, tools } = prompt

  const commit = Graph.commitTurn(
    new Map(),
    Graph.prepareTurn(new Map(), messages, tools),
    completion.reply,
    NodeId.make(0)
  )

  return {
    id,
    task: { type: "ReplayTask", data: row },
    agent: { config: {} },
    tools,
    nodes: commit.nodes.map(({ node }) => node),
    calls: [{ ...completion.call, node: commit.node }],
    info: {}
  }
}

const notSentOf = (
  dropped: ReadonlyArray<Settings.CapabilityName>,
  unread: ReadonlyArray<Settings.SamplingKey>
): Attempt["notSent"] => {
  const notSent = [
    ...dropped.map((capability) => ReplayTask.NotSent.cases.Unsupported.make({ capability })),
    ...unread.map((key) => ReplayTask.NotSent.cases.Unreadable.make({ key }))
  ]

  return Arr.isArrayNonEmpty(notSent) ? notSent : undefined
}

const checkedOf = (prompt: ClientRequest.Prompt, completion: ClientRequest.Completion): Attempt["checked"] => {
  if (!AnswerCheck.finished(Option.fromNullishOr(completion.call.finish_reason))) return undefined
  const asked = AnswerCheck.asked(prompt.tools, Option.fromUndefinedOr(Settings.ofCall(completion.call).settings))
  const checked = AnswerCheck.check(asked, completion.reply, Option.fromNullishOr(completion.call.finish_reason))

  return AnswerCheck.found(checked) ? checked : undefined
}

export const CANDIDATE: ClientRequest.ProduceOptions = { cachePrompt: true, fit: true, stream: true }

const replyAt = (
  replier: Replier,
  task: ReplayTask.Task,
  recorded: ReplayTask.Recorded,
  point: ReplayTask.CompletionPoint
): Effect.Effect<
  Option.Option<Replied>,
  ClientRequest.ProduceError | TraceBodies.BodyError | TrialSink.SinkError,
  ModelClient.ModelClient | TraceBodies.TraceBodies | TrialSink.TrialSink | SecureRandom.SecureRandom
> => {
  const written = (model: ModelId, sent: ReplayTask.Data, completion: ClientRequest.Completion) =>
    Effect.gen(function*() {
      const trace = attemptTrace(
        TraceId.make(yield* SecureRandom.SecureRandom.use((random) => random.uuidV4())),
        ReplayTask.toVerifiersRow(sent, recorded, point),
        ReplayTask.promptAt(sent, point.index),
        completion
      )

      const sink = yield* TrialSink.TrialSink
      yield* sink.attempt({ trace, model, completion })

      return { trace, reply: completion.reply }
    })

  return Match.valueTags(replier, {
    production: () =>
      Option.match(ReplayTask.recordedAt(recorded, point), {
        onNone: () => Effect.succeedNone,
        onSome: (completion) => Effect.asSome(written(recorded.model, task.data, completion))
      }),
    candidate: ({ model, prompt: asked }) =>
      Effect.gen(function*() {
        const { data, placement } = asked === undefined
          ? { data: task.data, placement: undefined }
          : ReplayTask.withSystemPrompt(task.data, asked)

        const { sent, prompt, unread } = ReplayTask.candidatePrompt(data, recorded, point.index, model)
        const client = yield* ModelClient.ModelClient
        const completion = yield* client.produce({ model, prompt, options: CANDIDATE })
        const checked = checkedOf(prompt, completion)

        if (checked !== undefined) {
          yield* AnswerCheck.log(checked, {
            taskKey: task.data.key,
            point: point.index,
            model,
            upstreamModel: completion.call.model ?? undefined
          })
        }

        const replied = yield* written(model, sent, completion)

        return Option.some({ ...replied, notSent: notSentOf(completion.dropped ?? [], unread), placement, checked })
      }),
    saved: ({ outcome, replies }) => {
      const attempt = outcome.attempts.find(({ point: { key } }) => key === point.key)
      const saved = replies.find(({ trace }) => trace === attempt?.trace)

      if (attempt === undefined || saved === undefined) {
        return Effect.die(new Error(`ReplayEnv: no saved attempt at point ${point.index}`))
      }

      const readReply = saved.reply !== undefined
        ? Effect.succeed(saved.reply)
        : TraceBodies.TraceBodies.use((bodies) => bodies.reply(saved.trace))

      return readReply.pipe(
        Effect.map((reply) =>
          Option.some({
            trace: attemptTrace(
              saved.trace,
              ReplayTask.toVerifiersRow(task.data, recorded, point),
              ReplayTask.promptAt(task.data, point.index),
              { reply, call: saved.call }
            ),
            reply,
            notSent: attempt.notSent,
            placement: attempt.placement,
            checked: attempt.checked
          })
        )
      )
    }
  })
}

const subjectOf: Record<Replier["_tag"], SubjectKind> = {
  production: "production",
  candidate: "candidate",
  saved: "candidate"
}

interface TrajectoryVerdict {
  readonly score: Score.Score | null
  readonly calls?: Arr.NonEmptyReadonlyArray<JudgeCallId>
}

const SKIPPED: TrajectoryVerdict = { score: null }

const judgeTrajectory = (
  trajectory: Trajectory.Judge["Service"],
  judge: TrajectoryJudge,
  task: ReplayTask.Task,
  steps: ReadonlyArray<Trajectory.Step>
): Effect.Effect<TrajectoryVerdict, Verifiers.VerifierError | ClientRequest.ProduceError> =>
  steps.length === 0 || (judge.maxPoints !== null && steps.length > judge.maxPoints)
    ? Effect.succeed(SKIPPED)
    : trajectory.judge({ judge, task: task.data, steps })

export const run = Effect.fn("ReplayEnv.run")(
  function*(
    config: Config,
    task: ReplayTask.Task,
    recorded: ReplayTask.Recorded,
    replier: Replier,
    pathBytes: Bytes
  ): Effect.fn.Return<
    Ran,
    never,
    | Verifiers.Verifiers
    | Trajectory.Judge
    | ModelClient.ModelClient
    | TraceBodies.TraceBodies
    | TrialSink.TrialSink
    | SecureRandom.SecureRandom
  > {
    yield* Effect.annotateCurrentSpan({
      env: config.id,
      taskKey: task.data.key,
      replier: replier._tag,
      pathBytes
    })
    const verifiers = yield* Verifiers.Verifiers
    const trajectoryJudge = yield* Trajectory.Judge
    const seeded = taskConfig(config.taskset)
    const subject = subjectOf[replier._tag]
    const scorers = taskConfig(scorersFor(subject, config.taskset))
    const concurrency = pointConcurrency(pathBytes)

    const attemptAt = Effect.fnUntraced(function*(point: ReplayTask.CompletionPoint) {
      const replied = yield* replyAt(replier, task, recorded, point).pipe(
        Effect.mapError((failure): PointFailure => ({
          failure,
          refused: Match.valueTags(failure, {
            ProduceError: ClientRequest.refuses,
            TraceBodyError: () => false,
            TrialSinkError: () => false
          })
        }))
      )

      if (Option.isNone(replied)) return Option.none()

      const { checked, notSent, placement, reply, trace } = replied.value

      const judging = judgesAt(scorers, {
        baseline: ReplayTask.baselineAt(task.data, recorded, point.index),
        reply,
        final: point.reference.final
      })

      const scores = yield* verifiers.score({
        config: judging,
        attempt: { ...trace, task: { ...trace.task, data: ReplayTask.toVerifiersRow(task.data, recorded, point) } },
        concurrency
      }).pipe(Effect.mapError((failure): PointFailure => ({ failure, refused: false })))

      const attempt = Wire.compact<Attempt>({
        point,
        trace: trace.id,
        scores: withScopedOutAsNull(seeded, scores),
        notSent,
        skipped: skippedBy(scorers, judging),
        placement,
        checked
      })

      return Option.some({ attempt, reply })
    })

    const chosen = points(config, task.data)

    const results = yield* Effect.forEach(chosen, (point) => Effect.result(attemptAt(point)), { concurrency })

    const completed = results.flatMap((result) => Result.isSuccess(result) ? Option.toArray(result.success) : [])

    const unreplied = Arr.zip(chosen, results).flatMap(([point, result]) =>
      Result.isSuccess(result) && Option.isNone(result.success) ? [point.index] : []
    )

    const refused = Arr.zip(chosen, results).flatMap(([point, result]) =>
      Result.isFailure(result) && result.failure.refused ? [point.index] : []
    )

    const pointFailures = results.flatMap((result) => Result.isFailure(result) ? [result.failure.failure] : [])
    const attempts = completed.map(({ attempt }) => attempt)
    const scored = episode(config, task.data, completed, subject)

    const judge = config.episode.rewards.trajectory ?? config.episode.metrics.trajectory

    const steps = completed.map(({ attempt, reply }): Trajectory.Step => ({
      point: attempt.point,
      baseline: ReplayTask.baselineAt(task.data, recorded, attempt.point.index),
      reply
    }))

    const trajectory = judge === null || Arr.isArrayNonEmpty(pointFailures)
      ? Result.succeed(undefined)
      : yield* Effect.result(Match.valueTags(replier, {
        production: () => Effect.succeed(SKIPPED),
        candidate: () => judgeTrajectory(trajectoryJudge, judge, task, steps),
        saved: () => judgeTrajectory(trajectoryJudge, judge, task, steps)
      }))

    const verdict = Result.getOrUndefined(trajectory)
    const failures = Result.isFailure(trajectory) ? [...pointFailures, trajectory.failure] : pointFailures
    const errors = failures.map(toError)

    const outcome = Wire.compact<Outcome>({
      attempts,
      scores: Wire.compact<Outcome["scores"]>({ ...scored.scores, trajectory: verdict?.score }),
      firstDivergence: scored.firstDivergence,
      unreplied: Arr.isArrayNonEmpty(unreplied) ? unreplied : undefined,
      refused: Arr.isArrayNonEmpty(refused) ? refused : undefined,
      errors: Arr.isArrayNonEmpty(errors) ? errors : undefined,
      judgeCalls: verdict?.calls
    })

    return { outcome, failures }
  }
)

const encodeCall = Schema.encodeSync(JudgeCall.JudgeCall)

const stored = <K, V>(got: ReadonlyMap<K, V>, key: K, what: string): V => {
  const value = got.get(key)

  if (value === undefined) throw new Error(`ReplayEnv.toEpisode: ${what} ${String(key)} wasn't read`)

  return value
}

export interface EpisodeResult {
  readonly id: string
  readonly runId: RunId
  readonly outcome: Outcome
}

export const toEpisode = (
  config: Config,
  task: ReplayTask.Task,
  result: EpisodeResult,
  traces: ReadonlyMap<TraceId, Trace.Trace>,
  judgeCalls: ReadonlyMap<JudgeCallId, JudgeCall.JudgeCall>,
  agent: string
): Episode.Episode => {
  const { attempts, scores, errors, judgeCalls: episodeCalls = [] } = result.outcome

  const episodeMetrics: Trace.Metrics = Record.fromEntries(
    episodeScorers(config).map(({ name, scoreIn }) => [name, Option.getOrNull(scoreIn(scores))] as const)
  )

  return Wire.compact<Episode.Episode>({
    id: result.id,
    task: { type: "ReplayTask", data: ReplayTask.toTaskData(task.data), key: task.data.key },
    run: { type: "eval", id: result.runId },
    ok: errors === undefined,
    errors: errors ?? [],
    traces: attempts.map((attempt, i) => {
      const trace = stored(traces, attempt.trace, "attempt trace")

      const calls = [...attempt.scores.judgeCalls ?? [], ...i === attempts.length - 1 ? episodeCalls : []].map((id) =>
        stored(judgeCalls, id, "judge call")
      )

      const usage = calls.flatMap(({ response }) => Option.toArray(JudgeCall.usage(response)))

      return Wire.compact<Trace.Trace>({
        ...trace,
        agent: { ...trace.agent, name: agent },
        rewards: Score.normalize(attempt.scores, config.required),
        metrics: { ...attempt.scores.metrics, ...episodeMetrics },
        info: calls.length === 0 ? trace.info : { ...trace.info, judge_calls: calls.map((call) => encodeCall(call)) },
        extra_usage: usage.length === 0 ? trace.extra_usage : [...trace.extra_usage ?? [], ...usage],
        is_completed: true,
        ok: true
      })
    })
  })
}

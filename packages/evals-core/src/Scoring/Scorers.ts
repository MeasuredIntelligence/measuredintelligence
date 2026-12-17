import {
  Array as Arr,
  Effect,
  Equivalence,
  Layer,
  Match,
  Option,
  Predicate,
  Record,
  Result,
  Schema,
  Struct
} from "effect"
import { toCodecOpenAI } from "effect/ai/OpenAiStructuredOutput"
import { type JudgeCallId, ModelId, ScorerName } from "../Ids.ts"
import type * as ClientRequest from "../Inference/ClientRequest.ts"
import * as ModelClient from "../Inference/ModelClient.ts"
import * as Settings from "../Inference/Settings.ts"
import * as Tokens from "../Inference/Tokens.ts"
import * as Digest from "../internal/digest.ts"
import * as ModelOutput from "../internal/modelOutput.ts"
import { askTwiceField, type ToolsShown } from "../internal/scoringFields.ts"
import * as Chat from "../Verifiers/Chat.ts"
import * as Criterion from "../Verifiers/Criterion.ts"
import type * as JudgeCall from "../Verifiers/JudgeCall.ts"
import * as JudgeConfig from "../Verifiers/JudgeConfig.ts"
import * as Message from "../Verifiers/Message.ts"
import type * as TaskConfig from "../Verifiers/TaskConfig.ts"
import type * as Tool from "../Verifiers/Tool.ts"
import type * as Trace from "../Verifiers/Trace.ts"
import * as Verifiers from "../Verifiers/Verifiers.ts"
import * as Wire from "../Wire.ts"
import type * as ReplayConfig from "./ReplayConfig.ts"
import type * as ReplayTask from "./ReplayTask.ts"
import * as Score from "./Score.ts"
import {
  CriteriaSettings,
  criterionMetric,
  type ExplainedCriterion,
  FunctionName,
  Guidance,
  JudgeContext,
  type JudgeName,
  NOT_APPLICABLE,
  TurnFilter
} from "./ScorerConfig.ts"
import * as Trajectory from "./Trajectory.ts"
import * as TrialSink from "./TrialSink.ts"

export * from "./ScorerConfig.ts"

type Fn = (reference: Message.Assistant, reply: Message.Assistant) => Option.Option<Score.Score>

interface Turns {
  readonly prompt: ReadonlyArray<Message.Message>
  readonly reference: Message.Assistant
  readonly reply: Message.Assistant
  readonly tools: ReadonlyArray<Tool.Tool>
  readonly system?: string | undefined
}

const sameKeys = Arr.makeEquivalence(Equivalence.String)

const toolCalls = (key: (call: Message.ToolCall) => string, ordered: boolean): Fn => (reference, reply) => {
  const expected = (reference.tool_calls ?? []).map(key)
  const actual = (reply.tool_calls ?? []).map(key)

  if (expected.length === 0 && actual.length === 0) return Option.none()

  return Option.some(Score.Score.make(
    sameKeys(ordered ? expected : expected.toSorted(), ordered ? actual : actual.toSorted()) ? 1 : 0
  ))
}

const toolOf = ({ name, namespace }: Message.ToolCall | Tool.Tool) => [namespace || "", name]

const callOf = (call: Message.ToolCall) =>
  JSON.stringify([
    ...toolOf(call),
    call.type === "custom" ? call.arguments : Message.canonicalArguments(call.arguments)
  ])

interface Vote<S> {
  readonly recorded: S
  readonly disagreed: boolean
}

interface Verdicts<S> {
  readonly settings: Settings.Settings
  readonly read: (
    text: string
  ) => Result.Result<{ readonly answer: Schema.Json; readonly recorded: S }, Schema.SchemaError>
  readonly vote: (answers: Arr.NonEmptyReadonlyArray<S>) => Vote<S>
}

const MAX_TOKENS = Tokens.TokenCount.make(8_192)

const verdictsOf = <A extends Schema.Json, E, S>(
  name: string,
  answer: Schema.Codec<A, E>,
  recorded: (answer: A) => S,
  vote: Verdicts<S>["vote"]
): Verdicts<S> => {
  const structured = toCodecOpenAI(answer)
  const decode = ModelOutput.decode(structured.codec)

  return {
    settings: {
      output: Settings.Output.cases.Json.make({
        name: Settings.OutputName.make(name),
        schema: Schema.decodeUnknownSync(Settings.JsonSchema)(structured.jsonSchema),
        strict: true
      }),
      maxTokens: MAX_TOKENS
    },
    read: (text) => Result.map(decode(text), (decoded) => ({ answer: decoded, recorded: recorded(decoded) })),
    vote
  }
}

export const voted = <S extends Score.Score | null>(scores: Arr.NonEmptyReadonlyArray<S>): Vote<S> => {
  const disagreed = scores.some((score) => score !== scores[0])
  const majority = scores.find((score) => scores.filter((each) => each === score).length * 2 > scores.length)

  if (majority !== undefined) return { recorded: majority, disagreed }

  const ranked = scores.filter((score): score is Exclude<S, null> => score !== null).toSorted((a, b) => a - b)

  return { recorded: ranked[Math.floor((ranked.length - 1) / 2)]!, disagreed }
}

const REASON = Schema.String.annotate({ description: "Brief reasoning, written before the verdict." })

const YesNo = Schema.Literals(["yes", "no"])

export const YES_NO_CHOICES = [Criterion.Choice.make("no"), Criterion.Choice.make("yes")]

const YES_NO = verdictsOf(
  "verdict",
  Schema.Struct({ reason: REASON, verdict: YesNo }),
  ({ verdict }) => Score.Score.make(Criterion.normalizeChoice(verdict, YES_NO_CHOICES)),
  voted
)

const placeholder = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export const fill = (template: string, fields: Readonly<Record<string, string>>): string =>
  textOf(filled(template, Record.map(fields, whole)).parts)

const hasImage = (content: Message.Content): boolean =>
  !Predicate.isString(content) && content.some((part) => part.type === "image_url")

const textOf = (content: Message.Content): string =>
  Predicate.isString(content)
    ? content
    : content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n")

interface Piece {
  readonly open: string
  readonly text: string
  readonly close: string
  readonly image?: Message.ImageUrlContentPart | undefined
}

const cuttable = (text: string): Piece => ({ open: "", text, close: "" })

const contentPieces = (prefix: string, content: Message.Content): ReadonlyArray<Piece> =>
  Predicate.isString(content) || !hasImage(content)
    ? [cuttable(`${prefix}${textOf(content)}`)]
    : content.map((part, i) => ({
      open: i === 0 ? prefix : "\n",
      text: part.type === "text" ? part.text : "",
      close: "",
      image: part.type === "text" ? undefined : part
    }))

const callPiece = (call: Message.ToolCall, separator: string): Piece => ({
  open: `${separator}→ ${call.name}(`,
  text: call.type === "custom" ? call.arguments : Message.canonicalArguments(call.arguments),
  close: ")"
})

const turnPieces = (turn: Message.Assistant): ReadonlyArray<Piece> => {
  const empty = textOf(turn.content ?? "") === "" && !hasImage(turn.content ?? "")
  const calls = turn.tool_calls ?? []

  if (empty && calls.length === 0) return [cuttable("(empty reply)")]

  return [
    ...(empty ? [] : contentPieces("", turn.content ?? "")),
    ...calls.map((call, i) => callPiece(call, i === 0 && empty ? "" : "\n"))
  ]
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`

interface Shown {
  readonly parts: ReadonlyArray<Message.ContentPart>
  readonly cut: boolean
}

const textPart = (text: string): Message.ContentPart => ({ type: "text", text })

const joined = (shown: ReadonlyArray<Shown>, separator: string): Shown => {
  const parts: Array<Message.ContentPart> = []

  for (const part of shown.flatMap((each, i) => i === 0 ? each.parts : [textPart(separator), ...each.parts])) {
    const last = parts.at(-1)

    if (last?.type === "text" && part.type === "text") parts[parts.length - 1] = textPart(last.text + part.text)
    else if (part.type !== "text" || part.text !== "") parts.push(part)
  }

  return { parts, cut: shown.some(({ cut }) => cut) }
}

const whole = (text: string): Shown => joined([{ parts: [textPart(text)], cut: false }], "")

const isEmpty = ({ parts }: Shown) => parts.length === 0

const filled = (template: string, fields: Readonly<Record<string, Shown>>): Shown => {
  const names = Record.keys(fields)

  const slots = names.length === 0
    ? [template]
    : template.split(new RegExp(`\\{(${names.map(placeholder).join("|")})\\}`))

  return joined(slots.map((slot, i) => i % 2 === 0 ? whole(slot) : fields[slot] ?? whole(`{${slot}}`)), "")
}

const capped = (pieces: ReadonlyArray<Piece>, maxChars: number | null): Shown => {
  let room = maxChars ?? Infinity

  return joined(
    pieces.map(({ close, image, open, text }) => {
      room = Math.max(0, room - open.length - close.length)

      const end = text.length <= room ? text.length : /[\uD800-\uDBFF]/.test(text[room - 1] ?? "") ? room - 1 : room
      room = Math.max(0, room - text.length)

      const kept = end === text.length
        ? text
        : `${text.slice(0, end)}[… ${plural(text.length - end, "character")} elided]`

      return {
        parts: [textPart(open), ...(image === undefined ? [] : [image]), textPart(`${kept}${close}`)],
        cut: end < text.length
      }
    }),
    ""
  )
}

const turnText = (turn: Message.Assistant, maxChars: number | null): Shown => capped(turnPieces(turn), maxChars)

export const render = (
  messages: ReadonlyArray<Message.Message>,
  conversation: ReadonlyArray<Message.Message> = messages,
  maxChars: number | null = null
): Shown => {
  const tools = new Map(
    conversation.flatMap((message) =>
      message.role === "assistant" ? (message.tool_calls ?? []).map((call) => [call.id, call.name] as const) : []
    )
  )

  const pieces = Match.type<Message.Message>().pipe(
    Match.discriminatorsExhaustive("role")({
      system: (message) => [contentPieces("system: ", message.content ?? "")],
      user: (message) => [contentPieces("user: ", message.content ?? "")],
      assistant: (message) => [[cuttable("assistant: "), ...turnPieces(message)]],
      tool: (message) => [
        contentPieces(
          `tool result (${tools.get(message.tool_call_id) ?? message.name ?? "unknown tool"}): `,
          message.content ?? ""
        )
      ]
    })
  )

  return joined(messages.flatMap(pieces).map((each) => capped(each, maxChars)), "\n\n")
}

interface Window {
  readonly opening: ReadonlyArray<Message.Message>
  readonly omitted: number
  readonly latest: ReadonlyArray<Message.Message>
}

const openingSystem = (conversation: ReadonlyArray<Message.Message>): number => {
  const end = conversation.findIndex((message) => message.role !== "system")

  return end === -1 ? conversation.length : end
}

const windowOf = (prompt: ReadonlyArray<Message.Message>, messages: number | null): Window | null => {
  if (messages === 0) return null

  const conversation = prompt.slice(openingSystem(prompt))
  const start = messages === null ? 0 : Math.max(0, conversation.length - messages)
  const opening = conversation.findIndex((message) => message.role === "user")
  const kept = opening !== -1 && opening < start ? [conversation[opening]!] : []

  return { opening: kept, omitted: start - kept.length, latest: conversation.slice(start) }
}

const windowMessages = (window: Window | null): ReadonlyArray<Message.Message> =>
  window === null ? [] : [...window.opening, ...window.latest]

const recent = (
  prompt: ReadonlyArray<Message.Message>,
  { latest, omitted, opening }: Window,
  maxChars: number | null
): Shown =>
  joined(
    [
      render(opening, prompt, maxChars),
      whole(omitted === 0 ? "" : `[… ${plural(omitted, "earlier message")} omitted]`),
      render(latest, prompt, maxChars)
    ].filter((shown) => !isEmpty(shown)),
    "\n\n"
  )

interface Asked {
  readonly prompt: ClientRequest.Prompt
  readonly cut: boolean
  readonly unseen: boolean
}

export interface Sight {
  readonly takes: (url: string) => boolean
  readonly perCall: number
}

const blind: Sight = { takes: () => false, perCall: 0 }

const defaultSight: Sight = {
  takes: (url) => url.startsWith("data:") || url.startsWith("https://"),
  perCall: Infinity
}

const UNSEEN = "[An image was here. It isn't shown to you, so you can't see it: don't assess anything that depends " +
  "on what it shows.]"

const ask = <S>(
  verdicts: Verdicts<S>,
  template: string,
  fields: Readonly<Record<string, Shown | string | null>>,
  sight: Sight
): Asked => {
  const shown = Record.toEntries(fields).flatMap(([name, value]) =>
    value === null ? [] : [[name, Predicate.isString(value) ? whole(value) : value] as const]
  )

  const kept = Record.keys(fields).reduce(
    (written, name) => fields[name] === null ? written.replace(`{${name}}\n\n`, "") : written,
    template
  )

  const { cut, parts } = filled(kept, Record.fromEntries(shown))
  const taken = parts.flatMap((part, at) => part.type === "image_url" && sight.takes(part.image_url.url) ? [at] : [])
  const sent = new Set(taken.slice(Math.max(0, taken.length - sight.perCall)))

  const { parts: content } = joined(
    [{ parts: parts.map((part, at) => part.type === "text" || sent.has(at) ? part : textPart(UNSEEN)), cut }],
    ""
  )

  return {
    prompt: {
      messages: [{ role: "user", content: sent.size === 0 ? textOf(content) : content }],
      tools: [],
      settings: verdicts.settings
    },
    cut,
    unseen: parts.some((part, at) => part.type === "image_url" && !sent.has(at))
  }
}

const guidanceBlock = (guidance: Guidance | null): string | null =>
  guidance === null ? null : `Instructions for this workload. Where they are more specific than the guidance above, \
follow them:
<guidance>
${guidance}
</guidance>`

const acceptedBy = (guidance: Guidance | null): string =>
  guidance === null ? "" : ", or the workload's instructions above accept it"

const DESCRIBED = `A tool's description is part of what the assistant was told, so a reply may rely on what one says.`

const definitionsBlock = (heading: string, tools: ReadonlyArray<Tool.Tool>, maxChars: number | null): Shown | null => {
  if (tools.length === 0) return null

  const definitions = joined(
    tools.map((tool) =>
      capped([{
        open: `- ${toolOf(tool).filter((part) => part !== "").join(".")}: `,
        text: [
          tool.description || "(no description)",
          ...(tool.parameters === undefined || Record.isEmptyRecord(tool.parameters)
            ? []
            : [`  Parameters (JSON Schema): ${JSON.stringify(tool.parameters)}`])
        ].join("\n"),
        close: ""
      }], maxChars)
    ),
    "\n"
  )

  return joined([whole(`${heading}\n<tools>\n`), definitions, whole("\n</tools>")], "")
}

const toolsShown: Record<
  ToolsShown,
  (offered: ReadonlyArray<Tool.Tool>, called: ReadonlySet<string>, maxChars: number | null) => Shown | null
> = {
  none: () => null,
  called: (offered, called, maxChars) =>
    definitionsBlock(
      `The tools called in what is shown below, as they were described to the assistant. These are only the tools \
that were called: the assistant may have been offered others, which aren't shown. ${DESCRIBED}`,
      offered.filter((tool) => called.has(JSON.stringify(toolOf(tool)))),
      maxChars
    ),
  all: (offered, _called, maxChars) =>
    definitionsBlock(
      `Every tool the assistant was offered, as each was described to it. ${DESCRIBED}`,
      offered,
      maxChars
    )
}

const toolsBlock = (
  offered: ReadonlyArray<Tool.Tool>,
  seen: ReadonlyArray<Message.Message>,
  conversation: ReadonlyArray<Message.Message>,
  { maxChars, tools }: { readonly maxChars: number | null; readonly tools: ToolsShown }
): Shown | null => {
  const calls = new Map(
    conversation.flatMap((message) =>
      message.role === "assistant" ? (message.tool_calls ?? []).map((call) => [call.id, toolOf(call)] as const) : []
    )
  )

  const called = seen.flatMap((message) => {
    if (message.role === "assistant") return (message.tool_calls ?? []).map(toolOf)

    if (message.role !== "tool") return []

    const answered = calls.get(message.tool_call_id)

    return answered !== undefined ? [answered] : message.name ? [["", message.name]] : []
  })

  return toolsShown[tools](offered, new Set(called.map((tool) => JSON.stringify(tool))), maxChars)
}

const SESSION = `The system prompt and the conversation below are the real, recorded history that led up to this \
point. They are there so you understand what is judged. They are fixed and are not being evaluated. Earlier messages \
may be left out.

System prompt:
<system>
{system}
</system>

The conversation, oldest first:
<conversation>
{conversation}
</conversation>`

const systemText = (system: string, conversation: ReadonlyArray<Message.Message>): Shown => {
  const shown = joined(
    [
      whole(system),
      ...conversation.slice(0, openingSystem(conversation)).map((message) =>
        capped(contentPieces("", message.content ?? ""), null)
      )
    ].filter((each) => !isEmpty(each)),
    "\n\n"
  )

  return isEmpty(shown) ? whole("(none)") : shown
}

const sessionBlock = ({ prompt, system }: Turns, { maxChars, messages }: JudgeContext): Shown | null => {
  const window = windowOf(prompt, messages)

  if (window === null) return null

  const conversation = recent(prompt, window, maxChars)

  return filled(SESSION, {
    system: systemText(system ?? "", prompt),
    conversation: isEmpty(conversation) ? whole("(none)") : conversation
  })
}

const turnsToolsBlock = (turns: Turns, context: JudgeContext, replies: ReadonlyArray<Message.Assistant>) =>
  toolsBlock(
    turns.tools,
    [...windowMessages(windowOf(turns.prompt, context.messages)), ...replies],
    [...turns.prompt, ...replies],
    context
  )

export const BaselineSettings = Schema.Struct({
  turns: TurnFilter,
  guidance: Schema.NullOr(Guidance),
  context: JudgeContext,
  askTwice: askTwiceField
}).annotate({ identifier: "BaselineSettings" })

export type BaselineSettings = typeof BaselineSettings.Type

interface Voted<S> extends Vote<S> {
  readonly calls: Arr.NonEmptyReadonlyArray<JudgeCallId>
}

type Caller = <S>(
  verdicts: Verdicts<S>,
  prompt: ClientRequest.Prompt
) => Effect.Effect<Voted<S>, Verifiers.VerifierError | ClientRequest.ProduceError>

export const askedTwice = (call: Caller): Caller => (verdicts, prompt) =>
  Effect.gen(function*() {
    const first = yield* Effect.all([call(verdicts, prompt), call(verdicts, prompt)], { concurrency: 2 })
    const vote = verdicts.vote(Arr.map(first, ({ recorded }) => recorded))

    if (!vote.disagreed) return { ...vote, calls: Arr.flatMap(first, ({ calls }) => calls) }

    const answered = [...first, yield* call(verdicts, prompt)] as const

    return {
      ...verdicts.vote(Arr.map(answered, ({ recorded }) => recorded)),
      calls: Arr.flatMap(answered, ({ calls }) => calls)
    }
  })

interface Judged {
  readonly reward: Score.Score | null
  readonly metrics: Readonly<Record<ScorerName, Score.Score | null>>
  readonly calls: ReadonlyArray<JudgeCallId>
  readonly cut: boolean
  readonly unseen: boolean
  readonly disagreed: boolean
}

interface Configured {
  readonly askTwice: boolean
  readonly judge: (
    turns: Turns,
    call: Caller,
    concurrency: number,
    sight: Sight
  ) => Effect.Effect<Judged, Verifiers.VerifierError | ClientRequest.ProduceError>
}

interface Judge {
  readonly metrics: (config: JudgeConfig.JudgeConfig, name: ScorerName) => ReadonlyArray<ScorerName>
  readonly configured: (config: JudgeConfig.JudgeConfig, name: ScorerName) => Effect.Effect<Configured>
}

const baselineJudge = (
  asking: (turns: Turns, settings: BaselineSettings) => {
    readonly template: string
    readonly fields: Readonly<Record<string, Shown | string | null>>
  }
) => {
  const decode = Schema.decodeUnknownEffect(BaselineSettings)

  const prompt = (turns: Turns, settings: BaselineSettings, sight: Sight = blind) => {
    const { fields, template } = asking(turns, settings)

    return ask(YES_NO, template, {
      ...fields,
      guidance: guidanceBlock(settings.guidance),
      accepted: acceptedBy(settings.guidance)
    }, sight)
  }

  const judge: Judge = {
    metrics: () => [],
    configured: (config) =>
      Effect.map(Effect.orDie(decode(config)), (settings) => ({
        askTwice: settings.askTwice,
        judge: (turns, call, _concurrency, sight) => {
          const asked = prompt(turns, settings, sight)

          return Effect.map(call(YES_NO, asked.prompt), (answered) => ({
            reward: answered.recorded,
            metrics: {},
            calls: answered.calls,
            cut: asked.cut,
            unseen: asked.unseen,
            disagreed: answered.disagreed
          }))
        }
      }))
  }

  return { verdicts: YES_NO, prompt, ...judge }
}

const EQUIVALENCE = `You are comparing two replies an AI assistant could give at the same point in a conversation. \
The baseline reply is what the assistant actually said. Decide whether the candidate reply is equivalent to it in \
substance.

Equivalent means the user, or a system acting on the reply, ends up in the same place: the same answer, the same \
facts and figures, the same decision, or the same tool calls with the same arguments in effect. Wording, tone, \
formatting, length, and the order of independent tool calls may differ. Extra detail is fine unless it changes or \
contradicts the substance. Leaving out something the baseline included that matters to the request makes the \
candidate not equivalent. If one reply calls tools and the other answers in text, they are not equivalent.

Only the candidate reply is judged. Long messages may be shortened. Don't count anything you can't see against the \
candidate.

{tools}

{session}

Baseline reply:
<baseline>
{baseline}
</baseline>

Candidate reply:
<candidate>
{candidate}
</candidate>

{guidance}

Explain your reasoning briefly in "reason", then set "verdict" to "yes" if the candidate is equivalent to the \
baseline{accepted}, or "no" if it is not.`

export const equivalence = baselineJudge((turns, { context }) => ({
  template: EQUIVALENCE,
  fields: {
    tools: turnsToolsBlock(turns, context, [turns.reference, turns.reply]),
    session: sessionBlock(turns, context),
    baseline: turnText(turns.reference, context.maxChars),
    candidate: turnText(turns.reply, context.maxChars)
  }
}))

const SENSIBLE_STEP = `You are reviewing one step taken by an AI assistant. Decide whether the candidate step is a \
sensible thing for the assistant to do next.

The baseline step is what the assistant actually did here. Treat it as one acceptable step, not the only one. A \
different step is sensible if it makes sensible progress on what the user asked, follows the system prompt, and \
uses the available tools sensibly. A step is not sensible if it ignores or misreads the request, contradicts the \
system prompt or facts established earlier, makes up information, calls a tool with arguments that don't fit the \
task, repeats work already done without reason, stops to answer when the task clearly needed more work, or keeps \
working when it was clearly time to answer.

Only the candidate step is judged. Long messages may be shortened. Don't count anything you can't see against the \
candidate.

{tools}

{session}

Baseline step:
<baseline>
{baseline}
</baseline>

Candidate step:
<candidate>
{candidate}
</candidate>

{guidance}

Explain your reasoning briefly in "reason", then set "verdict" to "yes" if the candidate step is sensible{accepted}, \
or "no" if it is not.`

export const sensibleStep = baselineJudge((turns, { context }) => ({
  template: SENSIBLE_STEP,
  fields: {
    tools: turnsToolsBlock(turns, context, [turns.reference, turns.reply]),
    session: sessionBlock(turns, context),
    baseline: turnText(turns.reference, context.maxChars),
    candidate: turnText(turns.reply, context.maxChars)
  }
}))

const meaningOf = (criterion: ExplainedCriterion, choice: Criterion.Choice): Option.Option<string> =>
  Record.get(criterion.meanings, choice)

const optionsOf = (criterion: ExplainedCriterion) => [
  ...criterion.choices.map((choice) => [choice, meaningOf(criterion, choice)] as const),
  ...(criterion.notApplicable === null ? [] : [[NOT_APPLICABLE, Option.some(criterion.notApplicable)] as const])
]

export const answerOf = (criterion: ExplainedCriterion) => {
  const answers = optionsOf(criterion)

  const verdict = answers.every(([, meaning]) => Option.isNone(meaning))
    ? Schema.Literals(answers.map(([answer]) => answer))
    : Schema.Union(
      answers.map(([answer, meaning]) =>
        Option.match(meaning, {
          onNone: () => Schema.Literal(answer),
          onSome: (description) => Schema.Literal(answer).annotate({ description })
        })
      )
    )

  return Schema.Struct({ reason: REASON, verdict }).annotate({ description: criterion.text })
}

export const verdictScore = (criterion: ExplainedCriterion, verdict: string): Score.Score | null =>
  verdict === NOT_APPLICABLE ? null : Score.Score.make(Criterion.normalizeChoice(verdict, criterion.choices))

export const criterionText = (criterion: ExplainedCriterion) =>
  [
    `- ${criterion.name}: ${criterion.text}`,
    "  Answer one of, worst to best:",
    ...criterion.choices.map((choice) => {
      const meaning = Option.match(meaningOf(criterion, choice), { onNone: () => "", onSome: (said) => `: ${said}` })

      return `  - ${JSON.stringify(choice)}${meaning}`
    }),
    ...(criterion.notApplicable === null
      ? []
      : [`  Or ${JSON.stringify(NOT_APPLICABLE)}: ${criterion.notApplicable}`])
  ].join("\n")

const CRITERIA_PROMPT =
  `You are grading one reply an AI assistant gave against the criteria below, each on its own. Only \
the reply is judged. Long messages may be shortened. Don't count anything you can't see against the reply.

{tools}

{session}

The reply:
<reply>
{reply}
</reply>

The criteria:
<criteria>
{criteria}
</criteria>

For each criterion, under its exact name, explain your reasoning briefly in "reason", then set "verdict" to exactly \
one of the answers listed under it.`

interface Call {
  readonly verdicts: Verdicts<Readonly<Record<string, Score.Score | null>>>
  readonly asked: Asked
}

const calls = (turns: Turns, settings: CriteriaSettings, sight: Sight): Array<Call> => {
  const { context, criteria, perCall } = settings

  return Arr.chunksOf(criteria, perCall ?? criteria.length).map((batch) => {
    const verdicts = verdictsOf(
      "verdicts",
      Schema.Struct(Record.fromEntries(batch.map((criterion) => [criterion.name, answerOf(criterion)]))),
      (answer) =>
        Record.fromEntries(batch.map((criterion) => [
          criterion.name,
          verdictScore(criterion, scoreOf(answer, criterion.name).verdict)
        ])),
      (answers) => {
        const votes = batch.map(({ name }) =>
          [name, voted(Arr.map(answers, (answer) => scoreOf(answer, name)))] as const
        )

        return {
          recorded: Record.fromEntries(votes.map(([name, { recorded }]) => [name, recorded])),
          disagreed: votes.some(([, { disagreed }]) => disagreed)
        }
      }
    )

    return {
      verdicts,
      asked: ask(verdicts, CRITERIA_PROMPT, {
        tools: turnsToolsBlock(turns, context, [turns.reply]),
        session: sessionBlock(turns, context),
        reply: turnText(turns.reply, context.maxChars),
        criteria: batch.map(criterionText).join("\n\n")
      }, sight)
    }
  })
}

const scoreOf = <V>(record: Readonly<Record<string, V>>, name: string): V =>
  Option.getOrThrowWith(Record.get(record, name), () => new Error(`Scorers: no answer for criterion ${name}`))

export const groupScore = (
  criteria: ReadonlyArray<ExplainedCriterion>,
  scores: Readonly<Record<string, Score.Score | null>>
): Score.Score | null => {
  const applied = criteria.flatMap(({ name, weight }) => {
    const score = scoreOf(scores, name)

    return score === null ? [] : [{ score, weight }]
  })

  const total = applied.reduce((sum, { weight }) => sum + weight, 0)

  return total > 0
    ? Score.Score.make(applied.reduce((sum, { score, weight }) => sum + score * weight, 0) / total)
    : null
}

const decodeCriteria = Schema.decodeUnknownEffect(CriteriaSettings)

const decodeNames = Schema.decodeUnknownSync(
  Schema.Struct({ criteria: Schema.Array(Schema.Struct({ name: ScorerName })) })
)

const merged = <V>(records: ReadonlyArray<Readonly<Record<string, V>>>): Readonly<Record<string, V>> =>
  Object.fromEntries(records.flatMap((record) => Object.entries(record)))

export const criteria = {
  metrics: (config: JudgeConfig.JudgeConfig, name: ScorerName) =>
    decodeNames(config).criteria.map((criterion) => criterionMetric(name, criterion.name)),
  configured: (config: JudgeConfig.JudgeConfig, name: ScorerName) =>
    Effect.map(Effect.orDie(decodeCriteria(config)), (settings): Configured => ({
      askTwice: settings.askTwice,
      judge: (turns, call, concurrency, sight) => {
        const asking = calls(turns, settings, sight)

        return Effect.map(
          Effect.forEach(asking, ({ asked, verdicts }) => call(verdicts, asked.prompt), { concurrency }),
          (answers): Judged => {
            const scores = merged(answers.map(({ recorded }) => recorded))

            return {
              reward: groupScore(settings.criteria, scores),
              metrics: Record.fromEntries(
                settings.criteria.map((criterion) => [
                  criterionMetric(name, criterion.name),
                  scoreOf(scores, criterion.name)
                ])
              ),
              calls: answers.flatMap((answered) => answered.calls),
              cut: asking.some(({ asked }) => asked.cut),
              unseen: asking.some(({ asked }) => asked.unseen),
              disagreed: answers.some((answered) => answered.disagreed)
            }
          }
        )
      }
    }))
} satisfies Judge

const TRAJECTORY = `You are evaluating whether a candidate AI assistant could stand in for the assistant that \
handled the conversation below.

The conversation shown is the real, recorded history, as it actually happened. At each marked step you also see \
the step the candidate took there, beside the baseline's: the step the original assistant took. Each candidate step \
is a single counterfactual step: the candidate was given exactly the recorded history up to that point and never saw \
its own earlier steps, only the original assistant's, and the conversation continues from the baseline step. The \
recorded history is fixed and is not being evaluated: only the candidate's steps are judged. Long messages may be \
shortened. Don't count anything you can't see against the candidate.

Judge each candidate step against the history before it, then judge the candidate overall. The baseline step is \
one acceptable step, not the only one. Across the steps, would the candidate have handled this conversation \
acceptably? That means making sensible progress, using tools sensibly, not stopping early when more work was \
needed, and not carrying on when it was time to answer.

Minor differences in wording or approach are fine. Weigh mistakes by their consequences: a single step that would \
have derailed the conversation, given a wrong answer, or taken a harmful action is enough for "no".

{tools}

System prompt:
<system>
{system}
</system>

The conversation, with the candidate's step beside the baseline's at each marked step:
<steps>
{steps}
</steps>

{guidance}

Explain your reasoning briefly in "reason", then set "verdict" to "yes" if the candidate would have handled this \
conversation acceptably{accepted}, or "no" if it would not.`

const stepsText = (
  task: ReplayTask.Data,
  steps: ReadonlyArray<Trajectory.Step>,
  maxChars: number | null
): Shown => {
  const ordered = steps.toSorted((a, b) => a.point.index - b.point.index)

  const marked = new Map<number, Trajectory.Step & { readonly number: number }>(
    ordered.map((step, i) => [step.point.index, { ...step, number: i + 1 }])
  )

  const opening = openingSystem(task.messages)

  return joined(
    task.messages.flatMap((message, index) => {
      const step = marked.get(index)

      if (index < opening) return []

      if (step === undefined) return [render([message], task.messages, maxChars)]

      return [
        joined([
          whole(`[step ${step.number}]\nbaseline: `),
          turnText(step.baseline, maxChars),
          whole("\ncandidate: "),
          turnText(step.reply, maxChars)
        ], "")
      ]
    }),
    "\n\n"
  )
}

export const trajectory = (
  task: ReplayTask.Data,
  steps: ReadonlyArray<Trajectory.Step>,
  judge: ReplayConfig.TrajectoryJudge,
  sight: Sight = blind
): ClientRequest.Prompt =>
  ask(YES_NO, TRAJECTORY, {
    guidance: guidanceBlock(judge.guidance),
    accepted: acceptedBy(judge.guidance),
    tools: toolsBlock(
      task.tools,
      [...task.messages, ...steps.flatMap(({ baseline, reply }) => [baseline, reply])],
      task.messages,
      judge.context
    ),
    system: systemText(task.system_prompt ?? "", task.messages),
    steps: stepsText(task, steps, judge.context.maxChars)
  }, sight).prompt

const functions: Record<FunctionName, Fn> = {
  match: toolCalls(callOf, false),
  match_ordered: toolCalls(callOf, true),
  same_tools: toolCalls((call) => JSON.stringify(toolOf(call)), false)
}

const baselineJudges: Record<JudgeName, Judge> = {
  equivalence,
  sensible_step: sensibleStep
}

const judges = { ...baselineJudges, criteria } satisfies Record<string, Judge>

const JudgeId = Schema.Literals(Record.keys(judges))

export type JudgeId = typeof JudgeId.Type

const isJudgeId = Schema.is(JudgeId)

const unscored = (names: ReadonlyArray<ScorerName>) => Record.fromEntries(names.map((name) => [name, null]))

export const seeded = (config: TaskConfig.TaskConfig): Verifiers.Scores => {
  const judged = (config.judges ?? []).flatMap((judge) => {
    return Option.toArray(
      Option.map(JudgeConfig.key(judge), (name) => ({
        name,
        metrics: isJudgeId(judge.id) ? judges[judge.id].metrics(judge, name) : []
      }))
    )
  })

  return {
    rewards: unscored([...Record.keys(config.rewards ?? {}), ...judged.map(({ name }) => name)]),
    metrics: unscored([...Record.keys(config.metrics ?? {}), ...judged.flatMap(({ metrics }) => metrics)]),
    cut: [],
    unseen: []
  }
}

const Given = Schema.Struct({ reason: Score.Reason, verdict: Criterion.Choice })

const isGiven = Schema.is(Given)

const decodeGiven = Schema.decodeUnknownOption(Schema.Union([Given, Schema.Record(ScorerName, Given)]))

export const Answered = Schema.Struct({ name: ScorerName, parsed: Schema.NullOr(Schema.Json) }).annotate({
  identifier: "JudgeAnswered"
})

export type Answered = typeof Answered.Type

export const Answer = Given.mapFields(Struct.assign({ name: ScorerName })).annotate({ identifier: "JudgeAnswer" })

export type Answer = typeof Answer.Type

export const answersOf = ({ name, parsed }: Answered): Array<Answer> =>
  Option.match(decodeGiven(parsed), {
    onNone: () => [],
    onSome: (given) =>
      isGiven(given)
        ? [{ name, ...given }]
        : Record.toEntries(given).map(([criterion, answer]) => ({ name: criterionMetric(name, criterion), ...answer }))
  })

const TRAJECTORY_NAME = ScorerName.make("trajectory")

const isFunctionName = Schema.is(FunctionName)

const unsupported = (scorer: ScorerName, cause: unknown = `no scorer runs ${scorer}`) =>
  new Verifiers.VerifierError({ reason: "Unsupported", scorer, cause })

const functionOf = (name: ScorerName, fn: Option.Option<string>): Effect.Effect<Fn, Verifiers.VerifierError> =>
  Option.match(Option.filter(fn, isFunctionName), {
    onNone: () => Effect.fail(unsupported(name)),
    onSome: (named) => Effect.succeed(functions[named])
  })

const decodeAssistant = Schema.decodeUnknownEffect(Message.Assistant)

const decodeModelId = Schema.decodeUnknownEffect(ModelId)

const decodeEffort = Schema.decodeUnknownEffect(Schema.NullOr(Settings.Effort))

const turnsOf = Effect.fnUntraced(function*(attempt: Trace.Trace) {
  const { answer, prompt, system_prompt } = attempt.task.data

  const reference = Option.getOrUndefined(
    yield* Effect.transposeOption(
      Option.map(
        Option.fromUndefinedOr(answer),
        (sent) =>
          decodeAssistant(sent).pipe(
            Effect.catchTag(
              "SchemaError",
              () => Effect.die(new Error(`Scorers: the answer of attempt ${attempt.id ?? "unknown"} didn't decode`))
            )
          )
      )
    )
  )

  const reply = (attempt.nodes ?? [])
    .flatMap(({ message, sampled }) => sampled === true && message.role === "assistant" ? [message] : [])
    .at(-1)

  if (reply === undefined) return yield* Effect.die(new Error("Scorers: the attempt trace has no reply"))

  return {
    prompt: Predicate.isString(prompt) ? [{ role: "user" as const, content: prompt }] : prompt ?? [],
    reference,
    reply,
    tools: attempt.tools ?? [],
    system: system_prompt ?? undefined
  }
})

export type JudgeAvailability = ReadonlyMap<ModelId, Result.Result<Sight, unknown>>

const sightFor = (
  availability: Option.Option<JudgeAvailability>,
  name: ScorerName,
  id: ModelId
): Effect.Effect<Sight, Verifiers.VerifierError> =>
  Option.match(availability, {
    onNone: () => Effect.succeed(defaultSight),
    onSome: (models) => {
      const read = models.get(id)

      if (read === undefined) return Effect.die(new Error(`Scorers: judge ${name}'s model ${id} wasn't read`))

      return Effect.fromResult(read).pipe(Effect.mapError((error) => unsupported(name, error)))
    }
  })

const recordedOf = (messages: ReadonlyArray<Message.Message>): ReadonlyArray<Message.Message> =>
  messages.map((message) =>
    message.role !== "user" || Predicate.isString(message.content) ? message : {
      ...message,
      content: message.content.map((part) =>
        part.type === "image_url"
          ? { type: "image_url", image_url: { url: `omitted:${Digest.ofText(part.image_url.url)}` } }
          : part
      )
    }
  )

const verdictOf = Effect.fnUntraced(function*<S>(
  client: ModelClient.ModelClient["Service"],
  sink: TrialSink.TrialSink["Service"],
  name: ScorerName,
  model: ModelId,
  verdicts: Verdicts<S>,
  prompt: ClientRequest.Prompt
): Effect.fn.Return<Voted<S>, Verifiers.VerifierError | ClientRequest.ProduceError> {
  const failed = (reason: Verifiers.VerifierError["reason"]) => (cause: unknown) =>
    new Verifiers.VerifierError({ reason, scorer: name, cause })

  const completion = yield* client.produce({ model, prompt })

  const read = verdicts.read(completion.reply.content ?? "")

  const call = yield* sink.judgeCall(
    judgeCall(name, model, recordedOf(prompt.messages), completion, Result.getOrUndefined(read)?.answer ?? null),
    completion.call
  ).pipe(Effect.mapError(failed("Unavailable")))

  const { recorded } = yield* Effect.fromResult(read).pipe(Effect.mapError(failed("Failed")))

  return { recorded, calls: [call], disagreed: false }
})

export const judgeCall = (
  name: ScorerName,
  model: ModelId,
  messages: ReadonlyArray<Message.Message>,
  completion: ClientRequest.Completion,
  parsed: Schema.Json | null
): JudgeCall.JudgeCall => {
  const usage = completion.call.usage

  return {
    name,
    request: { model, messages: messages.map(Chat.messageToWire) },
    response: {
      message: {
        role: "assistant",
        content: completion.reply.content ?? "",
        reasoning_content: null,
        tool_calls: null,
        provider_state: null
      },
      parsed,
      usage: usage == null ? null : {
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        cached_input_tokens: usage.cached_input_tokens ?? null,
        reasoning_tokens: usage.reasoning_tokens ?? null,
        cost: usage.cost ?? null
      }
    }
  }
}

const callerOf = (
  client: ModelClient.ModelClient["Service"],
  sink: TrialSink.TrialSink["Service"],
  name: ScorerName,
  model: ModelId,
  askTwice: boolean,
  effort: Settings.Effort | null
): Caller => {
  const once: Caller = (verdicts, prompt) =>
    verdictOf(
      client,
      sink,
      name,
      model,
      verdicts,
      effort === null
        ? prompt
        : {
          ...prompt,
          settings: { ...prompt.settings, reasoning: Settings.Reasoning.cases.Effort.make({ level: effort }) }
        }
    )

  return askTwice ? askedTwice(once) : once
}

const verifiers = (
  availability: Option.Option<JudgeAvailability>
): Layer.Layer<Verifiers.Verifiers, never, ModelClient.ModelClient | TrialSink.TrialSink> =>
  Layer.effect(
    Verifiers.Verifiers,
    Effect.gen(function*() {
      const client = yield* ModelClient.ModelClient
      const sink = yield* TrialSink.TrialSink

      return Verifiers.Verifiers.of({
        score: Effect.fn("Verifiers.score")(function*({ attempt, concurrency, config }) {
          const metrics = yield* Effect.forEach(
            Record.toEntries(config.metrics ?? {}),
            ([name, { fn }]) => Effect.map(functionOf(name, Option.fromNullishOr(fn)), (scorer) => ({ name, scorer }))
          )

          const rewards = yield* Effect.forEach(
            Record.toEntries(config.rewards ?? {}),
            ([name, { fn, weight }]) =>
              Effect.map(
                functionOf(name, Option.fromNullishOr(fn)),
                (scorer) => ({ name, scorer, weight: weight ?? 1 })
              )
          )

          const configured = yield* Effect.forEach(
            config.judges ?? [],
            Effect.fnUntraced(function*(judge) {
              const keyed = JudgeConfig.key(judge)

              if (Option.isNone(keyed)) return yield* Effect.die(new Error("Scorers: a judge without a key"))
              const name = keyed.value

              const code = isJudgeId(judge.id) ? judges[judge.id] : undefined

              if (code === undefined) return yield* unsupported(name)

              const model = yield* Effect.orDie(decodeModelId(judge.model))

              return {
                name,
                model,
                weight: judge.weight ?? 1,
                effort: yield* Effect.orDie(decodeEffort(judge.sampling?.reasoning_effort ?? null)),
                ...(yield* code.configured(judge, name))
              }
            })
          )

          const { prompt, reference, reply, system, tools } = yield* turnsOf(attempt)

          if (reference === undefined) return seeded(config)

          const turns = { prompt, reference, reply, tools, system }

          const judged = yield* Effect.forEach(
            configured,
            Effect.fnUntraced(function*({ askTwice, effort, judge, model, name, weight }) {
              const sight = yield* sightFor(availability, name, model)

              const scored = yield* judge(
                turns,
                callerOf(client, sink, name, model, askTwice, effort),
                concurrency,
                sight
              )

              return { name, weight, ...scored }
            })
          )

          const made = judged.flatMap((scored) => scored.calls)
          const disagreeing = judged.flatMap(({ disagreed, name }) => disagreed ? [name] : [])

          return Wire.compact<Verifiers.Scores>({
            metrics: {
              ...Record.fromEntries(
                metrics.map(({ name, scorer }) => [name, Option.getOrNull(scorer(reference, reply))])
              ),
              ...merged(judged.map((scored) => scored.metrics))
            },
            rewards: Record.fromEntries(
              [
                ...rewards.map(({ name, scorer, weight }) => ({
                  name,
                  score: Option.getOrNull(scorer(reference, reply)),
                  weight
                })),
                ...judged.map(({ name, reward, weight }) => ({ name, score: reward, weight }))
              ].map(({ name, score, weight }) => [name, score === null ? null : { score, weight }])
            ),
            judgeCalls: made.length === 0 ? undefined : made,
            cut: judged.flatMap(({ cut, name }) => cut ? [name] : []),
            unseen: judged.flatMap(({ name, unseen }) => unseen ? [name] : []),
            disagreed: Arr.isArrayNonEmpty(disagreeing) ? disagreeing : undefined
          })
        })
      })
    })
  )

const trajectoryJudge = (
  availability: Option.Option<JudgeAvailability>
): Layer.Layer<Trajectory.Judge, never, ModelClient.ModelClient | TrialSink.TrialSink> =>
  Layer.effect(
    Trajectory.Judge,
    Effect.gen(function*() {
      const client = yield* ModelClient.ModelClient
      const sink = yield* TrialSink.TrialSink

      return Trajectory.Judge.of({
        judge: Effect.fn("Trajectory.judge")(function*({ judge, steps, task }) {
          const sight = yield* sightFor(availability, TRAJECTORY_NAME, judge.model)
          const call = callerOf(client, sink, TRAJECTORY_NAME, judge.model, judge.askTwice, judge.reasoningEffort)
          const answered = yield* call(YES_NO, trajectory(task, steps, judge, sight))

          return { score: answered.recorded, calls: answered.calls }
        })
      })
    })
  )

export const layer = (
  availability: Option.Option<JudgeAvailability> = Option.none()
): Layer.Layer<Verifiers.Verifiers | Trajectory.Judge, never, ModelClient.ModelClient | TrialSink.TrialSink> =>
  Layer.merge(verifiers(availability), trajectoryJudge(availability))

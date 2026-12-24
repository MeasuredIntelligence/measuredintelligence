import {
  AnswerCheck,
  ChatCompletions,
  Ids,
  Message,
  type ModelCall,
  ReplayTask,
  TaskKey,
  Tool,
  Wire
} from "@measuredintelligence/evals-core"
import { Array as Arr, Equal, Match, Option, Predicate, Result, Schema, Struct } from "effect"
import {
  Analysis,
  type Assistant,
  type Edit,
  type Example,
  Group,
  type Input,
  type Issue,
  LabelHash,
  type Patch,
  type Prepared,
  type Recorded,
  type Split,
  type Target,
  type ToolIssue,
  TRAIN,
  VAL,
  type VisibleMessage
} from "./Preparation.ts"

export * from "./Preparation.ts"

export const visibleAssistant = (message: Message.Assistant): Assistant => Struct.omit(message, ["provider_state"])

export const visible = (message: Message.Message): VisibleMessage =>
  message.role === "assistant" ? visibleAssistant(message) : message

export const finished = (call: ModelCall.ModelCall): boolean =>
  Predicate.isNullish(call.error) && AnswerCheck.finished(Option.fromNullishOr(call.finish_reason))

const system = (input: Input) =>
  Option.map(Option.fromUndefinedOr(input.system_prompt), (content): Message.Message => ({ role: "system", content }))

export const openingGroup = (hashes: ReadonlyArray<Ids.MessageHash>): Group =>
  Group.make(TaskKey.of(Tool.hash([]), hashes))

export const group = (input: Input): Group =>
  Option.getOrElse(Option.fromUndefinedOr(input.group), () => {
    const opening = Option.orElse(system(input), () =>
      Option.filter(Arr.head(input.messages), (message) => message.role === "system"))

    const user = Arr.findFirst(input.messages, (message) =>
      message.role === "user")

    return openingGroup([...Option.toArray(opening), ...Option.toArray(user)].map(Message.hash))
  })

export const split = (name: Group, valEvery = 10): Split => {
  const hash = Message.hash({ role: "user", content: name })

  return valEvery > 0 && Number.parseInt(hash.slice(0, 8), 16) % valEvery === 0 ? VAL : TRAIN
}

export const assign = (
  name: Group,
  requested: Option.Option<Split>,
  existing: Option.Option<Split>
): Result.Result<Split, Issue> => {
  if (Option.isSome(requested) && Option.isSome(existing) && requested.value !== existing.value) {
    return Result.fail({ reason: "splitConflict" })
  }

  return Result.succeed(Option.getOrElse(Option.orElse(requested, () => existing), () => split(name)))
}

const decodeMessage = Schema.decodeUnknownOption(Message.Message, { onExcessProperty: "error" })

const apply = (input: Input, { replace = {}, ...fields }: Patch): Result.Result<Input, ReadonlyArray<Issue>> => {
  const messages = input.messages.map(visible)
  const issues: Array<Issue> = []

  for (const [position, change] of Object.entries(replace)) {
    const index = ReplayTask.MessageIndex.make(Number(position))
    const message = Option.flatMap(Arr.get(messages, index), (current) => decodeMessage({ ...current, ...change }))

    if (Option.isNone(message)) issues.push({ reason: "invalidPatch", index })
    else messages[index] = visible(message.value)
  }

  return issues.length > 0
    ? Result.fail(issues)
    : Result.succeed(Wire.compact<Input>({ ...input, ...fields, messages }))
}

const encode = Schema.encodeSync(Wire.Utf8Bytes)

const bytes = (value: Schema.Json): Ids.Bytes => Ids.Bytes.make(encode(JSON.stringify(value)).length)

export const labelHash = (key: string, value: string): LabelHash =>
  LabelHash.make(Message.hash({ role: "user", content: JSON.stringify([key, value]) }))

const toolKey = ({ name, namespace, type }: Pick<Tool.Tool, "name" | "namespace" | "type">) =>
  Tool.hash([Wire.compact<Tool.Tool>({ name, namespace, type })])

const toolChecker = (tools: ReadonlyArray<Tool.Tool>, warnings: Set<ToolIssue>) => {
  const offered = new Set(tools.map(toolKey))

  const asking: AnswerCheck.Asked = {
    tools: new Map(
      tools.flatMap((tool) =>
        (tool.type ?? "function") === "function" && Predicate.isNullish(tool.namespace) && tool.parameters !== undefined
          ? [[tool.name, tool.parameters] as const]
          : []
      )
    ),
    output: undefined,
    forced: undefined
  }

  return (message: Assistant): boolean => {
    const calls = Option.getOrElse(Option.fromNullishOr(message.tool_calls), () => [])
    let valid = true

    for (const call of calls) {
      if (!offered.has(toolKey(call))) warnings.add("undeclaredTool")

      if (call.type === "custom") continue

      if (call.arguments === "") {
        valid = false
        continue
      }

      const args = ChatCompletions.decodeArguments(ChatCompletions.Arguments.make(call.arguments), "exact")

      if (Result.isFailure(args) || !Wire.isJsonObject(args.success)) valid = false
    }

    if (!valid || calls.length === 0) return valid

    const checked = AnswerCheck.check(asking, message, Option.none())

    if (checked.violations.some(AnswerCheck.Violation.guards.OffSchema)) warnings.add("argumentsOffSchema")

    if (checked.unchecked.length > 0) warnings.add("uncheckedSchema")

    return true
  }
}

const selection = (input: Input, issues: Array<Issue>) => {
  const selected = new Set<ReplayTask.MessageIndex>()

  const all = () =>
    input.messages.flatMap(({ role }, index) => role === "assistant" ? [ReplayTask.MessageIndex.make(index)] : [])

  const train = Option.getOrElse(Option.fromUndefinedOr(input.train), all)

  if (train.length === 0) issues.push({ reason: "noTarget" })

  for (const index of train) {
    const message = Arr.get(input.messages, index)

    if (Option.isNone(message)) issues.push({ reason: "missingTarget", index })
    else if (message.value.role !== "assistant") issues.push({ reason: "notAssistant", index })
    else if (selected.has(index)) issues.push({ reason: "duplicateTarget", index })
    else selected.add(index)
  }

  return selected
}

const validate = (
  input: Input,
  recorded: ReadonlyMap<number, Recorded>,
  isEdited: (index: ReplayTask.MessageIndex, message: Assistant) => boolean
): Result.Result<Prepared, ReadonlyArray<Issue>> => {
  const issues: Array<Issue> = []
  const selected = selection(input, issues)
  const tools = Option.getOrElse(Option.fromUndefinedOr(input.tools), () => [])
  const toolsHash = Tool.hash(tools)
  const opening = Option.toArray(system(input))
  const prefixes: Array<Ids.TaskKey> = []
  const targets: Array<Target> = []
  const pending = new Set<string>()
  const systems = opening.map(Message.hash)
  const warnings = new Set<ToolIssue>()
  const checkAssistant = toolChecker(tools, warnings)
  let prompt = TaskKey.of(toolsHash, opening.map(Message.hash))
  let firstNonSystem = Option.none<Ids.MessageHash>()

  for (const [position, message] of input.messages.entries()) {
    const index = ReplayTask.MessageIndex.make(position)
    const hash = Message.hash(message)

    if (message.role === "system") systems.push(hash)
    else if (Option.isNone(firstNonSystem)) firstNonSystem = Option.some(hash)

    if (message.role === "tool" && !pending.delete(message.tool_call_id)) issues.push({ reason: "orphanResult", index })

    if (message.role === "assistant") {
      const calls = Option.getOrElse(Option.fromNullishOr(message.tool_calls), () => [])

      if (!checkAssistant(message)) issues.push({ reason: "invalidArguments", index })

      for (const call of calls) pending.add(call.id)

      if (selected.has(index)) {
        const edited = isEdited(index, message)

        if (calls.length === 0 && !Option.exists(Option.fromNullishOr(message.content), (text) => text.trim() !== "")) {
          issues.push({ reason: "emptyTarget", index })
        }

        if (!edited) {
          const source = Option.fromUndefinedOr(recorded.get(index))

          if (Option.isSome(source)) {
            if (!Predicate.isNullish(source.value.call.error)) issues.push({ reason: "failedTarget", index })
            else if (!AnswerCheck.finished(Option.fromNullishOr(source.value.call.finish_reason))) {
              issues.push({ reason: "unfinishedTarget", index })
            }
          }
        }

        targets.push({
          index,
          hash: TaskKey.completionPoint(prompt, hash),
          bytes: bytes(message),
          called: calls.map(({ name }) => name),
          edited
        })
      }
    }

    prompt = TaskKey.extend(prompt, hash)

    if (Option.isSome(firstNonSystem)) prefixes.push(prompt)
  }

  if (issues.length > 0 || !Arr.isArrayNonEmpty(targets)) return Result.fail(issues)

  const example = Wire.compact<Example>({ ...input, tools, train: Arr.map(targets, ({ index }) => index) })

  return Result.succeed({
    example,
    facts: {
      analysis: Wire.compact<Analysis>({
        firstNonSystem: Option.getOrUndefined(firstNonSystem),
        system: TaskKey.of(Tool.hash([]), systems),
        systems: Analysis.fields.systems.make(systems.length),
        labels: Option.toArray(Option.fromUndefinedOr(input.labels)).flatMap((labels) =>
          Object.entries(labels).map(([key, value]) => labelHash(key, value))
        ),
        issues: [...warnings]
      }),
      targets,
      tools: toolsHash,
      prefixes,
      bytes: bytes({ messages: [...opening, ...input.messages], tools })
    }
  })
}

export const prepare = (input: Input, patch: Option.Option<Patch>, recorded: ReadonlyArray<Recorded> = []) =>
  Result.flatMap(
    apply(input, Option.getOrElse(patch, () => ({}))),
    (updated) =>
      validate(
        updated,
        new Map(recorded.map((entry) => [entry.index, entry])),
        (index, message) =>
          Option.exists(Arr.get(input.messages, index), (before) => !Equal.equals(visible(before), message))
      )
  )

export const edit = ({ example, facts }: Prepared, change: Edit) => {
  const updated = Match.valueTags(change, {
    Replace: ({ input }) => apply(input, {}),
    Patch: ({ patch }) => apply(example, patch)
  })

  const previouslyEdited = new Set(facts.targets.filter(({ edited }) => edited).map(({ index }) => index))

  const uneditedHashes = new Set(
    example.messages.flatMap((message, index) =>
      message.role === "assistant" && !previouslyEdited.has(ReplayTask.MessageIndex.make(index))
        ? [Message.hash(message)]
        : []
    )
  )

  const isEdited = Match.valueTags(change, {
    Patch: () => (index: ReplayTask.MessageIndex, message: Assistant) =>
      previouslyEdited.has(index) ||
      Option.exists(Arr.get(example.messages, index), (before) => !Equal.equals(visible(before), message)),
    Replace: () => (_index: ReplayTask.MessageIndex, message: Assistant) => !uneditedHashes.has(Message.hash(message))
  })

  return Result.flatMap(updated, (next) =>
    validate(
      Wire.compact<Input>({
        ...next,
        source: example.source,
        group: Option.getOrElse(Option.fromUndefinedOr(next.group), () => group(example)),
        split: Option.getOrUndefined(
          Option.orElse(Option.fromUndefinedOr(next.split), () => Option.fromUndefinedOr(example.split))
        )
      }),
      new Map(),
      isEdited
    ))
}

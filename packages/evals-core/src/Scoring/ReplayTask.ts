import { Option, Predicate, Schema, Struct } from "effect"
import {
  CompletionPointKey,
  type MessageHash,
  ModelId,
  type NodeId,
  PromptVersion,
  TraceId,
  WorkloadId
} from "../Ids.ts"
import type * as ClientRequest from "../Inference/ClientRequest.ts"
import * as Settings from "../Inference/Settings.ts"
import type * as NodeSummary from "../Trace/NodeSummary.ts"
import * as TaskKey from "../Trace/TaskKey.ts"
import type * as Graph from "../Verifiers/Graph.ts"
import * as Message from "../Verifiers/Message.ts"
import type { MessageNode } from "../Verifiers/MessageNode.ts"
import * as TaskConfig from "../Verifiers/TaskConfig.ts"
import * as TaskData from "../Verifiers/TaskData.ts"
import * as Tool from "../Verifiers/Tool.ts"
import * as Wire from "../Wire.ts"
import { MessageIndex, Placement, type PromptText, RecordedCall, Turn } from "./ReplayTurn.ts"
import type { TurnMatch } from "./TurnMatch.ts"

export * from "./ReplayTurn.ts"

export * from "./TurnMatch.ts"

export const Data = TaskData.TaskData.schema.mapFields(Struct.assign({
  key: TaskKey.TaskKey,
  system_prompt: Schema.optionalKey(Schema.String),
  messages: Schema.Array(Message.Message),
  tools: Schema.Array(Tool.Tool),
  group: TraceId,
  workload: WorkloadId,
  source_prompt_version: Schema.optionalKey(PromptVersion)
})).annotate({ identifier: "ReplayTaskData" })

export type Data = typeof Data.Type

const RecordedReply = RecordedCall.mapFields((fields) => ({
  reply: Message.Assistant,
  ...fields
})).annotate({ identifier: "ReplayTaskRecordedReply" })

type RecordedReply = typeof RecordedReply.Type

export const Recorded = Schema.Struct({
  model: ModelId,
  replies: Schema.Array(Schema.NullOr(RecordedReply))
}).annotate({ identifier: "ReplayTaskRecorded" })

export type Recorded = typeof Recorded.Type

export const Task = Schema.Struct({
  data: Data,
  config: TaskConfig.TaskConfig
}).annotate({ identifier: "ReplayTask" })

export type Task = typeof Task.Type

export interface PathStep {
  readonly message: Message.Message
  readonly reply: Message.Message
  readonly stored: RecordedCall | undefined
}

export const fromPath = (input: {
  readonly key: TaskKey.TaskKey
  readonly group: TraceId
  readonly workload: WorkloadId
  readonly sourcePromptVersion: PromptVersion | undefined
  readonly model: ModelId
  readonly tools: ReadonlyArray<Tool.Tool>
  readonly path: ReadonlyArray<PathStep>
}) => {
  const [first, ...rest] = input.path

  const system = first?.message.role === "system" && Predicate.isString(first.message.content)
    ? first.message.content
    : undefined

  const conversation = system === undefined ? input.path : rest

  return {
    data: Wire.compact<Data>({
      key: input.key,
      system_prompt: system,
      messages: conversation.map(({ message }) => message),
      tools: input.tools,
      group: input.group,
      workload: input.workload,
      source_prompt_version: input.sourcePromptVersion
    }),
    recorded: {
      model: input.model,
      replies: conversation.map(({ reply, stored }) =>
        stored === undefined || reply.role !== "assistant"
          ? null
          : Wire.compact<RecordedReply>({ reply, call: stored.call, firstTokenMs: stored.firstTokenMs })
      )
    } satisfies Recorded
  }
}

const DEFAULT_GROUP = TraceId.make("local")

const DEFAULT_WORKLOAD = WorkloadId.make("local")

const DEFAULT_MODEL = ModelId.make("recorded")

export const fromMessages = (input: {
  readonly messages: ReadonlyArray<Message.Message>
  readonly tools?: ReadonlyArray<Tool.Tool> | undefined
  readonly systemPrompt?: string | undefined
  readonly model?: ModelId | undefined
  readonly key?: TaskKey.TaskKey | undefined
  readonly group?: TraceId | undefined
  readonly workload?: WorkloadId | undefined
  readonly calls?: Readonly<Record<number, RecordedCall>> | undefined
}) => {
  const tools = input.tools ?? []
  const [first, ...rest] = input.messages
  const lifted = input.systemPrompt === undefined && first?.role === "system" && Predicate.isString(first.content)
  const system = lifted ? first.content : input.systemPrompt
  const messages = lifted ? rest : input.messages
  const offset = lifted ? 1 : 0

  const all: ReadonlyArray<Message.Message> = system === undefined
    ? messages
    : [{ role: "system", content: system }, ...messages]

  return {
    data: Wire.compact<Data>({
      key: input.key ?? TaskKey.of(Tool.hash(tools), all.map(Message.hash)),
      system_prompt: system,
      messages,
      tools,
      group: input.group ?? DEFAULT_GROUP,
      workload: input.workload ?? DEFAULT_WORKLOAD
    }),
    recorded: {
      model: input.model ?? DEFAULT_MODEL,
      replies: messages.map((reply, index) => {
        const stored = input.calls?.[index + offset]

        return stored === undefined || reply.role !== "assistant"
          ? null
          : Wire.compact<RecordedReply>({ reply, call: stored.call, firstTokenMs: stored.firstTokenMs })
      })
    } satisfies Recorded
  }
}

export const matches = (match: TurnMatch, message: Message.Assistant): boolean =>
  matchesCalled(match, (message.tool_calls ?? []).map(({ name }) => name))

export const matchesCalled = ({ tools }: TurnMatch, names: ReadonlyArray<Tool.Name>): boolean => {
  if (tools === null) return true

  if (Predicate.isString(tools)) return { any: names.length > 0, none: names.length === 0 }[tools]

  return names.some((name) => tools.includes(name))
}

export interface AssistantTurn {
  readonly index: MessageIndex
  readonly tools: ReadonlyArray<Tool.Name>
}

const opensWithSystemPrompt = ([first]: ReadonlyArray<NodeSummary.Summarized>): boolean =>
  first?.summary.role === "system" && first.summary.content !== "parts"

export const turnsOf = (path: ReadonlyArray<NodeSummary.Summarized>): Array<AssistantTurn> =>
  (opensWithSystemPrompt(path) ? path.slice(1) : path).flatMap(({ called, summary }, index) =>
    summary.role === "assistant" ? [{ index: MessageIndex.make(index), tools: called }] : []
  )

export const CompletionPoint = Schema.Struct({
  index: MessageIndex,
  prompt: TaskKey.TaskKey,
  key: CompletionPointKey,
  reference: Turn
}).annotate({ identifier: "CompletionPoint" })

export type CompletionPoint = typeof CompletionPoint.Type

const conversation = (task: Data): ReadonlyArray<Message.Message> =>
  task.system_prompt === undefined ? task.messages : [{ role: "system", content: task.system_prompt }, ...task.messages]

export const promptAt = (task: Data, index: MessageIndex): ClientRequest.Prompt => ({
  messages: conversation(task).slice(0, index + (task.system_prompt === undefined ? 0 : 1)),
  tools: task.tools
})

export const withSystemPrompt = (task: Data, prompt: PromptText) => {
  const [first] = task.messages
  const opening = task.system_prompt === undefined && first?.role === "system" ? first : undefined

  const laterSystemKept = Placement.fields.laterSystemKept.make(
    task.messages.filter(({ role }) => role === "system").length - (opening === undefined ? 0 : 1)
  )

  if (opening === undefined) {
    return {
      data: { ...task, system_prompt: prompt } satisfies Data,
      placement: {
        placed: task.system_prompt === undefined ? "added" : "replaced",
        laterSystemKept,
        partsDropped: Placement.fields.partsDropped.make(0)
      } satisfies Placement
    }
  }

  return {
    data: { ...task, messages: [{ role: "system", content: prompt }, ...task.messages.slice(1)] } satisfies Data,
    placement: {
      placed: "replaced",
      laterSystemKept,
      partsDropped: Placement.fields.partsDropped.make(
        Predicate.isString(opening.content) ? 0 : Math.max(opening.content.length - 1, 0)
      )
    } satisfies Placement
  }
}

export const candidatePrompt = (task: Data, recorded: Recorded, index: MessageIndex, model: ModelId) => {
  const sent = model === recorded.model ? task : {
    ...task,
    messages: task.messages.map((message, i) =>
      i < index && message.role === "assistant"
        ? Struct.omit(message, ["reasoning_content", "provider_state"])
        : message
    )
  }

  const replied = recorded.replies[index]
  const { settings, unread } = replied == null ? { settings: undefined, unread: [] } : Settings.ofCall(replied.call)
  const prompt: ClientRequest.Prompt = { ...promptAt(sent, index), settings }

  return { sent, prompt, unread }
}

export const recordedAt = (recorded: Recorded, point: CompletionPoint): Option.Option<ClientRequest.Completion> =>
  Option.fromNullishOr(recorded.replies[point.index])

export const referenceAt = (task: Data, index: MessageIndex): Message.Assistant => {
  const reference = task.messages[index]

  if (reference?.role !== "assistant") throw new Error(`ReplayTask.referenceAt: message ${index} isn't an assistant's`)

  return reference
}

export const baselineAt = (task: Data, recorded: Recorded, index: MessageIndex): Message.Assistant =>
  recorded.replies[index]?.reply ?? referenceAt(task, index)

export const pointAt = (task: Data, index: MessageIndex): CompletionPoint => {
  const reference = referenceAt(task, index)
  const prompt = TaskKey.of(Tool.hash(task.tools), promptAt(task, index).messages.map(Message.hash))
  const last = task.messages.findLastIndex((each) => each.role === "assistant")

  return {
    index,
    prompt,
    key: TaskKey.completionPoint(prompt, Message.hash(reference)),
    reference: { kind: (reference.tool_calls?.length ?? 0) > 0 ? "tool_call" : "text", final: index === last }
  }
}

export const supersedes = (nodes: ReadonlyArray<Pick<MessageNode, "parent">>, a: NodeId, b: NodeId): boolean => {
  let parent = nodes[a]?.parent

  while (parent !== undefined && parent !== null) {
    if (parent === b) return true
    parent = nodes[parent]?.parent
  }

  return false
}

export const pathKey = (nodes: ReadonlyArray<Graph.NodeKey>, leaf: NodeId): TaskKey.TaskKey => {
  const messages: Array<MessageHash> = []
  let node = nodes[leaf]

  while (node !== undefined) {
    messages.unshift(node.messageHash)

    if (node.parent === null) {
      if (node.toolsHash === null) throw new RangeError(`ReplayTask.pathKey: root ${node.id} has no tools hash`)

      return TaskKey.of(node.toolsHash, messages)
    }

    node = nodes[node.parent]
  }

  throw new RangeError(`ReplayTask.pathKey: the path from ${leaf} leaves the graph`)
}

const encodeData = Schema.encodeSync(Data)

const decodeTaskData = Schema.decodeUnknownOption(TaskData.TaskData)

const undecoded = (task: Data) => () => new Error(`ReplayTask: task ${task.key} isn't verifiers' TaskData`)

export const toTaskData = (task: Data): TaskData.TaskData =>
  Option.getOrThrowWith(decodeTaskData(encodeData(task)), undecoded(task))

export const toVerifiersRow = (task: Data, recorded: Recorded, point: CompletionPoint): TaskData.TaskData => {
  const { messages, ...data } = encodeData({
    ...task,
    messages: [...task.messages.slice(0, point.index), baselineAt(task, recorded, point.index)]
  })

  return Option.getOrThrowWith(
    decodeTaskData({ ...data, prompt: messages.slice(0, point.index), answer: messages[point.index] }),
    undecoded(task)
  )
}

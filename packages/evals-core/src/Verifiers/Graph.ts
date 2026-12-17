/**
 * Port of verifiers' message graph (`verifiers/v1/graph.py`):
 *
 * - {@link key} is `_node_key` (`graph.py:324-331`), and {@link Index} is the head index over it
 *   (`_head_index`, `graph.py:334-341`), built from a graph's nodes by {@link headIndex}.
 * - {@link prepareTurn} is `prepare_turn` (`graph.py:576-621`).
 * - {@link commitTurn} is `PendingTurn.commit` with `_commit_turn` (`graph.py:530-541`, `:778-962`) for a
 *   turn without token ids.
 * - {@link commitPrompt} is `PendingTurn.commit_prompt` (`graph.py:547-573`), which verifiers calls for a request
 *   a rollout stopped before inference (`interception/server.py:742-746`).
 * - {@link mergeTools} is how `commit` folds a turn's tools into the trace's (`graph.py:533-539`).
 * - {@link leaves} and {@link path} are `leaves` and `path` (`graph.py:980-995`).
 * - {@link walk} is the walk `path` makes, up a node's parents to its root.
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { Schema } from "effect"
import { MessageHash, NodeId, ToolsHash } from "../Ids.ts"
import * as Message from "./Message.ts"
import * as MessageNode from "./MessageNode.ts"
import * as Tool from "./Tool.ts"

const key = (parent: NodeId | null, toolsHash: ToolsHash | null, messageHash: MessageHash): string =>
  parent === null ? `root:${toolsHash ?? ""}:${messageHash}` : `${parent}:${messageHash}`

export type Index = ReadonlyMap<string, NodeId>

export const NodeKey = Schema.Struct({
  id: NodeId,
  parent: Schema.NullOr(NodeId),
  toolsHash: Schema.NullOr(ToolsHash),
  messageHash: MessageHash
}).annotate({ identifier: "GraphNodeKey" })

export type NodeKey = typeof NodeKey.Type

export const headIndex = (nodes: Iterable<NodeKey>): Index =>
  new Map(Array.from(nodes, (node) => [key(node.parent, node.toolsHash, node.messageHash), node.id] as const))

export interface PendingTurn {
  readonly prompt: ReadonlyArray<Message.Message>
  readonly tools: ReadonlyArray<Tool.Tool>
  readonly toolsHash: ToolsHash
  readonly prefix: ReadonlyArray<NodeId>
}

const lookup = (index: Index, parent: NodeId | null, toolsHash: ToolsHash, message: Message.Message) =>
  index.get(key(parent, parent === null ? toolsHash : null, Message.hash(message)))

export const prepareTurn = (
  index: Index,
  prompt: ReadonlyArray<Message.Message>,
  tools: ReadonlyArray<Tool.Tool>
): PendingTurn => prepareHashed(index, prompt, prompt.map(Message.hash), tools)

export const prepareHashed = (
  index: Index,
  prompt: ReadonlyArray<Message.Message>,
  hashes: ReadonlyArray<MessageHash>,
  tools: ReadonlyArray<Tool.Tool>
): PendingTurn => {
  const toolsHash = Tool.hash(tools)
  const prefix: Array<NodeId> = []

  for (const messageHash of hashes) {
    const parent = prefix.at(-1) ?? null
    const existing = index.get(key(parent, parent === null ? toolsHash : null, messageHash))

    if (existing === undefined) break
    prefix.push(existing)
  }

  return { prompt, tools, toolsHash, prefix }
}

interface Appended {
  readonly id: NodeId
  readonly node: MessageNode.MessageNode
  readonly messageHash: MessageHash
  readonly root: { readonly toolsHash: ToolsHash; readonly tools: ReadonlyArray<Tool.Tool> } | null
}

export interface Commit {
  readonly nodes: ReadonlyArray<Appended>
  readonly node: NodeId
  readonly index: Index
}

export interface PromptCommit {
  readonly nodes: ReadonlyArray<Appended>
  readonly node?: NodeId | undefined
  readonly index: Index
}

const appending = (index: Index, turn: PendingTurn, nextId: NodeId) => {
  const next = new Map(index)
  const nodes: Array<Appended> = []
  const prefix = [...turn.prefix]

  while (prefix.length < turn.prompt.length) {
    const existing = lookup(next, prefix.at(-1) ?? null, turn.toolsHash, turn.prompt[prefix.length]!)

    if (existing === undefined) break
    prefix.push(existing)
  }

  let parent: NodeId | null = prefix.at(-1) ?? null

  const append = (message: Message.Message, sampled: boolean): NodeId => {
    const id = NodeId.make(nextId + nodes.length)
    const messageHash = Message.hash(message)
    const root = parent === null ? { toolsHash: turn.toolsHash, tools: turn.tools } : null
    const node = MessageNode.fromStored({ message, parent: parent ?? undefined, tools: root?.tools, sampled })
    nodes.push({ id, node, messageHash, root })
    next.set(key(parent, root?.toolsHash ?? null, messageHash), id)

    return id
  }

  for (const message of turn.prompt.slice(prefix.length)) parent = append(message, false)

  return { next, nodes, parent, append }
}

export const commitTurn = (
  index: Index,
  turn: PendingTurn,
  reply: Message.Assistant,
  nextId: NodeId
): Commit => {
  const { next, nodes, parent, append } = appending(index, turn, nextId)
  const node = lookup(next, parent, turn.toolsHash, reply) ?? append(reply, true)

  return { nodes, node, index: next }
}

export const commitPrompt = (index: Index, turn: PendingTurn, nextId: NodeId): PromptCommit => {
  const { next, nodes, parent } = appending(index, turn, nextId)

  return { nodes, node: parent ?? undefined, index: next }
}

const toolIdentity = (tool: Tool.Tool): string =>
  JSON.stringify([tool.namespace ?? null, tool.name, tool.type ?? "function"])

export const mergeTools = (
  existing: ReadonlyArray<Tool.Tool>,
  added: ReadonlyArray<Tool.Tool>
): ReadonlyArray<Tool.Tool> => [
  ...new Map([...existing, ...added].map((tool) => [toolIdentity(tool), tool] as const)).values()
]

export interface Linked {
  readonly parent?: NodeId | null
}

export const leaves = (nodes: ReadonlyArray<Linked>): ReadonlyArray<NodeId> => {
  const parents = new Set(nodes.flatMap(({ parent }) => parent == null ? [] : [parent]))

  return nodes.flatMap((_, id) => parents.has(NodeId.make(id)) ? [] : [NodeId.make(id)])
}

export const walk = <N extends Linked>(
  nodes: ReadonlyArray<N>,
  node: NodeId
): Array<{ readonly id: NodeId; readonly node: N }> => {
  const steps: Array<{ readonly id: NodeId; readonly node: N }> = []

  for (let at: NodeId | null | undefined = node; at != null;) {
    const found: N | undefined = nodes[at]

    if (found === undefined) throw new RangeError(`Graph.walk: no node ${at}`)
    steps.push({ id: at, node: found })
    at = found.parent
  }

  return steps.toReversed()
}

export const path = (nodes: ReadonlyArray<MessageNode.MessageNode>, node: NodeId): ReadonlyArray<Message.Message> =>
  walk(nodes, node).map((step) => step.node.message)

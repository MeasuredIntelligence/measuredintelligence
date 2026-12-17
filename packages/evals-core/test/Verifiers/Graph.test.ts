import { describe, expect, it } from "@effect/vitest"
import { Graph, Ids, Message, type MessageNode, Tool } from "@measuredintelligence/evals-core"
import { recording } from "@measuredintelligence/evals-core/fixtures/verifiers/recording"

interface Built {
  readonly index: Graph.Index
  readonly nodes: ReadonlyArray<MessageNode.MessageNode>
  readonly tools: ReadonlyArray<Tool.Tool>
}

const empty: Built = { index: new Map(), nodes: [], tools: [] }

const record = (
  built: Built,
  turn: { readonly messages: ReadonlyArray<Message.Message>; readonly tools: ReadonlyArray<Tool.Tool> },
  reply: Message.Assistant
): Built & { readonly node: Ids.NodeId } => {
  const pending = Graph.prepareTurn(built.index, turn.messages, turn.tools)
  const commit = Graph.commitTurn(built.index, pending, reply, Ids.NodeId.make(built.nodes.length))

  return {
    index: commit.index,
    nodes: [...built.nodes, ...commit.nodes.map(({ node }) => node)],
    tools: Graph.mergeTools(built.tools, turn.tools),
    node: commit.node
  }
}

const user = (content: string): Message.Message => ({ role: "user", content })

const reply = (content: string): Message.Assistant => ({ role: "assistant", content })

const tool = (name: string, description: string): Tool.Tool => ({
  type: "function",
  name: Tool.Name.make(name),
  description
})

describe("Graph", () => {
  it("builds the graph and tools verifiers' prepare_turn and commit build, on every fixture episode", () => {
    for (const graph of recording.graphs) {
      const built = graph.turns.reduce((acc, turn) => record(acc, turn, turn.reply), empty)
      expect({ name: graph.name, nodes: built.nodes, tools: built.tools }).toEqual({
        name: graph.name,
        nodes: graph.nodes,
        tools: graph.tools
      })
    }
  })

  it("answers each turn with the node holding its reply", () => {
    for (const graph of recording.graphs) {
      graph.turns.reduce((acc, turn) => {
        const next = record(acc, turn, turn.reply)
        expect(next.nodes[next.node]?.message).toEqual(turn.reply)

        return next
      }, empty)
    }
  })

  it("reuses the node of a reply identical to an earlier one under the same prompt", () => {
    const prompt = { messages: [user("dummy question")], tools: [] }
    const first = record(empty, prompt, reply("dummy answer"))
    const again = record(first, prompt, reply("dummy answer"))

    expect(again.nodes).toEqual(first.nodes)
    expect(again.node).toBe(first.node)
  })

  it("commits a turn prepared before the graph grew without repeating what grew", () => {
    const messages = [user("dummy one"), reply("dummy two"), user("dummy three")]
    const before = Graph.prepareTurn(new Map(), messages, [])
    const grown = record(empty, { messages: messages.slice(0, 2), tools: [] }, reply("dummy other"))
    const commit = Graph.commitTurn(grown.index, before, reply("dummy four"), Ids.NodeId.make(grown.nodes.length))

    expect(commit.nodes.map(({ node }) => node)).toEqual([
      { parent: 1, message: messages[2], sampled: false },
      { parent: grown.nodes.length, message: reply("dummy four"), sampled: true }
    ])
  })

  it("gives each node it appends its id and its key's parts, and a root its tools", () => {
    const tools = [tool("dummy_tool", "dummy")]
    const pending = Graph.prepareTurn(new Map(), [user("dummy question")], tools)
    const commit = Graph.commitTurn(new Map(), pending, reply("dummy answer"), Ids.NodeId.make(5))

    expect(commit.nodes.map(({ id, messageHash, root }) => ({ id, messageHash, root }))).toEqual([
      { id: 5, messageHash: Message.hash(user("dummy question")), root: { toolsHash: Tool.hash(tools), tools } },
      { id: 6, messageHash: Message.hash(reply("dummy answer")), root: null }
    ])
    expect(commit.node).toBe(6)
  })

  it("indexes a stored graph's nodes as committing its turns indexed them, on every fixture episode", () => {
    for (const graph of recording.graphs) {
      const built = graph.turns.reduce((acc, turn) => record(acc, turn, turn.reply), empty)

      const stored = built.nodes.map((node, id) => ({
        id: Ids.NodeId.make(id),
        parent: node.parent ?? null,
        toolsHash: node.parent == null ? Tool.hash(node.tools ?? []) : null,
        messageHash: Message.hash(node.message)
      }))

      expect(Graph.headIndex(stored), graph.name).toEqual(built.index)
    }
  })

  it("finds each fixture graph's leaves, and each leaf's path, as verifiers does", () => {
    for (const graph of recording.graphs) {
      const built = graph.turns.reduce((acc, turn) => record(acc, turn, turn.reply), empty)
      const leaves = Graph.leaves(built.nodes)

      expect({ leaves, branches: leaves.map((leaf) => Graph.path(built.nodes, leaf)) }, graph.name).toEqual({
        leaves: graph.leaves,
        branches: graph.branches
      })
    }
  })

  it("keeps each tool where it was first seen, with its latest definition", () => {
    expect(Graph.mergeTools([tool("a", "old"), tool("b", "b")], [tool("c", "c"), tool("a", "new")])).toEqual([
      tool("a", "new"),
      tool("b", "b"),
      tool("c", "c")
    ])
  })
})

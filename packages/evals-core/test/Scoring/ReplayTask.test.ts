import { describe, expect, it } from "@effect/vitest"
import {
  Episode,
  type Graph,
  Ids,
  Message,
  MessageNode,
  NodeSummary,
  ReplayTask,
  TaskData,
  TaskKey,
  Time,
  Tool
} from "@measuredintelligence/evals-core"
import { tracesText } from "@measuredintelligence/evals-core/fixtures/verifiers/traces"
import { Option, Schema, Struct } from "effect"

const messages = [
  { role: "user", content: "Where's order 123?" },
  { role: "assistant", tool_calls: [{ id: "call_1", name: "get_order", arguments: "{\"order_id\": 123}" }] },
  { role: "tool", tool_call_id: "call_1", content: "{\"status\": \"shipped\"}" },
  { role: "assistant", content: "It shipped, arriving Friday." }
]

const tools = [{ name: "get_order", parameters: { type: "object" } }]

const system = { role: "system", content: "You are a support agent." } as const

const decodedTools = Schema.decodeSync(Schema.Array(Tool.Tool))(tools)

const decodedMessages = Schema.decodeUnknownSync(Schema.Array(Message.Message))(messages)

const key = TaskKey.of(Tool.hash(decodedTools), [system, ...decodedMessages].map(Message.hash))

const fixture = {
  key,
  system_prompt: system.content,
  messages,
  tools,
  group: "explicit:org_9f2c:sess_7f3a",
  workload: "wl_01",
  source_prompt_version: "5f1c8e0a2b7d4c9e8f3a6b1d0c2e4f7a"
}

const decode = Schema.decodeUnknownSync(ReplayTask.Data)

const encode = Schema.encodeSync(ReplayTask.Data)

const task = decode(fixture)

const pointAt = (index: number): ReplayTask.CompletionPoint => {
  const prompt = TaskKey.of(Tool.hash(task.tools), [system, ...task.messages.slice(0, index)].map(Message.hash))
  const reference = task.messages[index]

  if (reference?.role !== "assistant") throw new Error(`the fixture's message ${index} isn't an assistant's`)

  return {
    index: ReplayTask.MessageIndex.make(index),
    prompt,
    key: TaskKey.completionPoint(prompt, Message.hash(reference)),
    reference: {
      kind: (reference.tool_calls?.length ?? 0) > 0 ? "tool_call" : "text",
      final: index === task.messages.findLastIndex((each) => each.role === "assistant")
    }
  }
}

describe("ReplayTask.Data", () => {
  it("decodes and encodes back unchanged, and survives structuredClone", () => {
    expect(encode(task)).toEqual(fixture)
    expect(decode(structuredClone(task))).toEqual(task)
  })

  it("decodes verifiers' recorded production task, keyed by the path to the trace's last reply", () => {
    const episode = Schema.decodeUnknownSync(Episode.Episode)(JSON.parse(tracesText.split("\n")[0]!))
    const trace = episode.traces![0]!
    const recorded = decode(trace.task.data)
    expect(recorded.key).toBe(trace.task.key)

    const nodes = trace.nodes ?? []
    const path: Array<MessageNode.MessageNode> = []
    const leaf = (trace.calls ?? []).findLast((call) => call.node != null)?.node

    for (let id = leaf; id != null; id = nodes[id]!.parent) path.unshift(nodes[id]!)
    expect(recorded.key).toBe(
      TaskKey.of(Tool.hash(path[0]!.tools ?? []), path.map((node) => Message.hash(node.message)))
    )
  })

  it("is a verifiers TaskData on the wire, keeping its own fields", () => {
    const data = Schema.decodeSync(TaskData.TaskData)(encode(task))
    expect(data["messages"]).toEqual(messages)
    expect(data["group"]).toBe(fixture.group)
    expect(data.system_prompt).toBe(system.content)
  })

  it("is the point at an assistant message, and none at another message", () => {
    for (const index of [1, 3]) {
      expect(ReplayTask.pointAt(task, ReplayTask.MessageIndex.make(index))).toEqual(pointAt(index))
    }

    expect(() => ReplayTask.pointAt(task, ReplayTask.MessageIndex.make(0))).toThrow()
    expect(() => ReplayTask.pointAt(task, ReplayTask.MessageIndex.make(messages.length))).toThrow()
  })

  it("a completion point survives structuredClone", () => {
    const point = pointAt(1)
    expect(Schema.decodeSync(ReplayTask.CompletionPoint)(structuredClone(point))).toEqual(point)
    expect(() => Schema.decodeSync(ReplayTask.CompletionPoint)({ ...point, index: -1 })).toThrow()
  })
})

const call = Schema.decodeUnknownSync(Episode.Episode)(JSON.parse(tracesText.split("\n")[0]!))
  .traces![0]!.calls!.find((each) => each.node != null)!

const served = Ids.ModelId.make("dummy/served")

const unrecorded: ReplayTask.Recorded = { model: served, replies: [] }

const heard = {
  ...task,
  messages: [...task.messages.slice(0, 3), { role: "assistant" as const, content: "It shipped..." }]
}

const interrupted: ReplayTask.Recorded = {
  model: served,
  replies: [null, null, null, { reply: ReplayTask.referenceAt(task, ReplayTask.MessageIndex.make(3)), call }]
}

describe("ReplayTask.recordedAt", () => {
  const reply = ReplayTask.referenceAt(task, ReplayTask.MessageIndex.make(3))
  const firstTokenMs = Time.Millis.make(320)

  const recorded: ReplayTask.Recorded = {
    model: served,
    replies: [null, null, null, { reply, call, firstTokenMs }]
  }

  it("is the reply recorded at a point, with the call that replied with it and its first token", () => {
    expect(ReplayTask.recordedAt(recorded, pointAt(3))).toEqual(Option.some({ reply, call, firstTokenMs }))
  })

  it("is none at a point no recorded call replied at", () => {
    expect(ReplayTask.recordedAt(recorded, pointAt(1))).toEqual(Option.none())
  })
})

describe("ReplayTask.baselineAt", () => {
  it("is production's whole reply where the caller heard it cut short", () => {
    expect(ReplayTask.baselineAt(heard, interrupted, ReplayTask.MessageIndex.make(3))).toEqual(messages[3])
  })

  it("is the message at a point no recorded call replied at", () => {
    expect(ReplayTask.baselineAt(heard, unrecorded, ReplayTask.MessageIndex.make(3))).toEqual(heard.messages[3])
    expect(ReplayTask.baselineAt(task, interrupted, ReplayTask.MessageIndex.make(1))).toEqual(messages[1])
  })
})

describe("ReplayTask.toVerifiersRow", () => {
  it("is the task's data with the messages before the point as prompt and the reference as answer", () => {
    const row = ReplayTask.toVerifiersRow(task, unrecorded, pointAt(3))
    expect(Schema.decodeSync(TaskData.TaskData)(Schema.encodeSync(TaskData.TaskData)(row))).toEqual(row)
    expect(row.prompt).toEqual(messages.slice(0, 3))
    expect(row["answer"]).toEqual(messages[3])
    expect(row.system_prompt).toBe(system.content)
    expect(row["group"]).toBe(fixture.group)
    expect(row).not.toHaveProperty("messages")
  })

  it("is the row the task's whole encoded data gives, at every point", () => {
    const { messages: encoded, ...data } = encode(task)

    for (const index of [1, 3]) {
      expect(ReplayTask.toVerifiersRow(task, unrecorded, pointAt(index))).toEqual(
        Schema.decodeSync(TaskData.TaskData)({ ...data, prompt: encoded.slice(0, index), answer: encoded[index] })
      )
    }
  })

  it("answers with production's whole reply where the caller heard it cut short", () => {
    const at = ReplayTask.pointAt(heard, ReplayTask.MessageIndex.make(3))
    const row = ReplayTask.toVerifiersRow(heard, interrupted, at)

    expect(row.prompt).toEqual(messages.slice(0, 3))
    expect(row["answer"]).toEqual(messages[3])
  })

  it("survives structuredClone", () => {
    const row = ReplayTask.toVerifiersRow(task, unrecorded, pointAt(1))
    expect(Schema.decodeSync(TaskData.TaskData)(structuredClone(row))).toEqual(row)
  })
})

describe("ReplayTask.matches", () => {
  const decodeMatch = Schema.decodeUnknownSync(ReplayTask.TurnMatch)
  const decodeAssistant = Schema.decodeUnknownSync(Message.Assistant)

  const calling = (...names: ReadonlyArray<string>) =>
    decodeAssistant({
      role: "assistant",
      content: "One moment.",
      tool_calls: names.map((name, i) => ({ id: `call_${i}`, name, arguments: "{}" }))
    })

  const turns = {
    text: decodeAssistant({ role: "assistant", content: "It shipped." }),
    lookup: calling("get_order"),
    escalation: calling("get_order", "escalate_to_human")
  }

  const matches = {
    every: {},
    calls: { tools: "any" },
    texts: { tools: "none" },
    escalations: { tools: ["escalate_to_human"] },
    either_tool: { tools: ["escalate_to_human", "refund_order"] }
  }

  const matching = (turn: keyof typeof turns) =>
    Object.entries(matches).flatMap(([name, match]) =>
      ReplayTask.matches(decodeMatch(match), turns[turn]) ? [name] : []
    )

  it("matches every turn, those that call any tool or none, or those that call any of the tools it names", () => {
    expect(matching("text")).toEqual(["every", "texts"])
    expect(matching("lookup")).toEqual(["every", "calls"])
    expect(matching("escalation")).toEqual(["every", "calls", "escalations", "either_tool"])
  })

  it("defaults to every turn, and refuses no tool, a tool twice, and a name it doesn't have", () => {
    expect(decodeMatch({})).toEqual({ tools: null })
    expect(() => decodeMatch({ tools: [] })).toThrow()
    expect(() => decodeMatch({ tools: ["get_order", "get_order"] })).toThrow()
    expect(() => decodeMatch({ tools: "all" })).toThrow()
  })
})

describe("ReplayTask.supersedes", () => {
  const graph = Schema.decodeUnknownSync(Schema.Array(MessageNode.MessageNode))([
    { message: system, tools: [] },
    { parent: 0, message: messages[0] },
    { parent: 1, message: messages[1] },
    { parent: 2, message: messages[2] },
    { parent: 2, message: { role: "tool", tool_call_id: "call_1", content: "{}" } },
    { message: { role: "user", content: "Hi" }, tools: [] }
  ])

  const node = Ids.NodeId.make

  it("a longer path supersedes each path it continues", () => {
    expect(ReplayTask.supersedes(graph, node(3), node(2))).toBe(true)
    expect(ReplayTask.supersedes(graph, node(3), node(1))).toBe(true)
    expect(ReplayTask.supersedes(graph, node(4), node(1))).toBe(true)
  })

  it("not the other way round, not itself, and not a sibling or another root's path", () => {
    expect(ReplayTask.supersedes(graph, node(2), node(3))).toBe(false)
    expect(ReplayTask.supersedes(graph, node(3), node(3))).toBe(false)
    expect(ReplayTask.supersedes(graph, node(3), node(4))).toBe(false)
    expect(ReplayTask.supersedes(graph, node(4), node(3))).toBe(false)
    expect(ReplayTask.supersedes(graph, node(5), node(0))).toBe(false)
  })
})

describe("ReplayTask.pathKey", () => {
  const sibling = { role: "tool", tool_call_id: "call_1", content: "{}" } as const
  const nodes = [system, ...decodedMessages.slice(0, 3), sibling, decodedMessages[0]!]
  const parents = [null, 0, 1, 2, 2, null] as const
  const rootTools = { 0: decodedTools, 5: [] } as const

  const graph: ReadonlyArray<Graph.NodeKey> = nodes.map((message, id) => ({
    id: Ids.NodeId.make(id),
    parent: parents[id] === null ? null : Ids.NodeId.make(parents[id]!),
    toolsHash: id === 0 || id === 5 ? Tool.hash(rootTools[id]) : null,
    messageHash: Message.hash(message)
  }))

  const node = Ids.NodeId.make

  it("is the key of the path from the root to the leaf, without reading a message", () => {
    expect(ReplayTask.pathKey(graph, node(3))).toBe(
      TaskKey.of(Tool.hash(decodedTools), [system, ...decodedMessages.slice(0, 3)].map(Message.hash))
    )
    expect(ReplayTask.pathKey(graph, node(4))).toBe(
      TaskKey.of(Tool.hash(decodedTools), [system, ...decodedMessages.slice(0, 2), sibling].map(Message.hash))
    )
    expect(ReplayTask.pathKey(graph, node(5))).toBe(TaskKey.of(Tool.hash([]), [Message.hash(decodedMessages[0]!)]))
  })

  it("throws on a leaf the graph doesn't hold", () => {
    expect(() => ReplayTask.pathKey(graph, node(9))).toThrow(RangeError)
  })
})

const sentAt = (data: ReplayTask.Data) =>
  data.messages.flatMap((message, index) =>
    message.role === "assistant" ? [ReplayTask.promptAt(data, ReplayTask.MessageIndex.make(index)).messages] : []
  )

describe("ReplayTask.turnsOf", () => {
  const compiled = (opening: Message.Message) => {
    const path = [opening, ...decodedMessages]

    const { data } = ReplayTask.fromPath({
      key,
      group: Ids.TraceId.make("t_dummy"),
      workload: Ids.WorkloadId.make("wl_dummy"),
      sourcePromptVersion: undefined,
      model: served,
      tools: decodedTools,
      path: path.map((message) => ({ message, reply: message, stored: undefined }))
    })

    return {
      turns: ReplayTask.turnsOf(path.map(NodeSummary.summarized)),
      held: data.messages.flatMap((message, index) => message.role === "assistant" ? [index] : [])
    }
  }

  it("reads each assistant turn at its index in the task's messages, whether its system message is text or parts", () => {
    const parts = Schema.decodeSync(Message.Message)({
      role: "system",
      content: [{ type: "text", text: "You are a support agent." }]
    })

    for (const opening of [system, parts]) {
      const { held, turns } = compiled(opening)

      expect(turns.map(({ index }) => index)).toEqual(held)
    }
  })

  it("reads a system message recorded before its form was, as text", () => {
    expect(
      ReplayTask.turnsOf([
        { summary: { role: "system" }, preview: Option.none(), called: [] },
        ...decodedMessages.map(NodeSummary.summarized)
      ])
        .map(({ index }) => index)
    )
      .toEqual(compiled(system).held)
  })
})

describe("ReplayTask.withSystemPrompt", () => {
  const prompt = ReplayTask.PromptText.make("dummy alternate prompt")

  const asSent = { role: "system", content: prompt }

  const unprompted = Struct.omit(fixture, ["system_prompt"])

  it("replaces a task's system prompt, keeping every message at its index", () => {
    const { data, placement } = ReplayTask.withSystemPrompt(task, prompt)

    expect(placement).toEqual({ placed: "replaced", laterSystemKept: 0, partsDropped: 0 })
    expect(data.messages).toEqual(task.messages)
    expect(sentAt(data)).toEqual(sentAt(task).map(([, ...rest]) => [asSent, ...rest]))
  })

  it("replaces a leading system message of content parts in place, its later parts with it, and counts them", () => {
    const parts = decode({
      ...unprompted,
      messages: [
        {
          role: "system",
          content: [{ type: "text", text: "dummy instructions" }, { type: "text", text: "dummy session data" }]
        },
        ...messages
      ]
    })

    const { data, placement } = ReplayTask.withSystemPrompt(parts, prompt)

    expect(placement).toEqual({ placed: "replaced", laterSystemKept: 0, partsDropped: 1 })
    expect(data.messages).toEqual([asSent, ...parts.messages.slice(1)])
    expect(data).not.toHaveProperty("system_prompt")
    expect(sentAt(data)).toEqual(sentAt(parts).map(([, ...rest]) => [asSent, ...rest]))
  })

  it("replaces a leading system message of one text in place", () => {
    const leading = decode({ ...unprompted, messages: [system, ...messages] })

    const { data, placement } = ReplayTask.withSystemPrompt(leading, prompt)

    expect(placement).toEqual({ placed: "replaced", laterSystemKept: 0, partsDropped: 0 })
    expect(data.messages).toEqual([asSent, ...leading.messages.slice(1)])
  })

  it("adds the prompt in front of a task that opens with no system message", () => {
    const bare = decode(unprompted)

    const { data, placement } = ReplayTask.withSystemPrompt(bare, prompt)

    expect(placement).toEqual({ placed: "added", laterSystemKept: 0, partsDropped: 0 })
    expect(data.messages).toEqual(bare.messages)
    expect(sentAt(data)).toEqual(sentAt(bare).map((sent) => [asSent, ...sent]))
  })

  it("keeps each later system message, and counts them", () => {
    const facts = { role: "system", content: "dummy facts" }
    const later = decode({ ...fixture, messages: [facts, ...messages.slice(0, 2), facts, ...messages.slice(2)] })

    const { data, placement } = ReplayTask.withSystemPrompt(later, prompt)

    expect(placement).toEqual({ placed: "replaced", laterSystemKept: 2, partsDropped: 0 })
    expect(data.messages).toEqual(later.messages)
  })
})

describe("ReplayTask.fromMessages", () => {
  it("builds a valid task with deterministic defaults from empty messages and omitted tools", () => {
    const first = ReplayTask.fromMessages({ messages: [] })
    const second = ReplayTask.fromMessages({ messages: [] })

    expect(first).toEqual(second)
    expect(first.data).toEqual({
      key: TaskKey.of(Tool.hash([]), []),
      messages: [],
      tools: [],
      group: "local",
      workload: "local"
    })
    expect(first.data).not.toHaveProperty("system_prompt")
    expect(first.recorded).toEqual({ model: "recorded", replies: [] })
    expect(Schema.decodeSync(ReplayTask.Data)(Schema.encodeSync(ReplayTask.Data)(first.data))).toEqual(
      first.data
    )
    expect(Schema.decodeSync(ReplayTask.Recorded)(Schema.encodeSync(ReplayTask.Recorded)(first.recorded)))
      .toEqual(first.recorded)
  })

  it("keeps messages in place with no system prompt and omits explicit undefined firstTokenMs", () => {
    const { data, recorded } = ReplayTask.fromMessages({
      messages: decodedMessages,
      calls: {
        0: { call },
        1: { call, firstTokenMs: undefined },
        3: { call, firstTokenMs: Time.Millis.make(150) }
      }
    })

    expect(data).not.toHaveProperty("system_prompt")
    expect(data.messages).toEqual(decodedMessages)
    expect(data.tools).toEqual([])
    expect(data.key).toBe(TaskKey.of(Tool.hash([]), decodedMessages.map(Message.hash)))
    expect(recorded.replies).toEqual([
      null,
      { reply: decodedMessages[1], call },
      null,
      { reply: decodedMessages[3], call, firstTokenMs: 150 }
    ])
    expect("firstTokenMs" in recorded.replies[1]!).toBe(false)
  })

  it("lifts a leading string system message into system_prompt and offsets calls by original message index", () => {
    const withLeading = [system, ...decodedMessages]

    const { data, recorded } = ReplayTask.fromMessages({
      messages: withLeading,
      tools: decodedTools,
      model: served,
      group: Ids.TraceId.make("dummy-group"),
      workload: Ids.WorkloadId.make("wl_dummy"),
      calls: {
        0: { call },
        2: { call, firstTokenMs: Time.Millis.make(42) },
        4: { call, firstTokenMs: undefined }
      }
    })

    expect(data.system_prompt).toBe(system.content)
    expect(data.messages).toEqual(decodedMessages)
    expect(data.tools).toEqual(decodedTools)
    expect(data.key).toBe(key)
    expect(data.group).toBe("dummy-group")
    expect(data.workload).toBe("wl_dummy")
    expect(recorded).toEqual({
      model: served,
      replies: [
        null,
        { reply: decodedMessages[1], call, firstTokenMs: 42 },
        null,
        { reply: decodedMessages[3], call }
      ]
    })
    expect("firstTokenMs" in recorded.replies[3]!).toBe(false)

    const viaSystemPrompt = ReplayTask.fromMessages({
      messages: decodedMessages,
      tools: decodedTools,
      systemPrompt: system.content
    })

    expect(viaSystemPrompt.data.key).toBe(data.key)
    expect(viaSystemPrompt.data.system_prompt).toBe(system.content)
    expect(viaSystemPrompt.data.messages).toEqual(decodedMessages)
  })

  it("keeps a multipart leading system message in place without offsetting calls", () => {
    const parts = Schema.decodeSync(Message.Message)({
      role: "system",
      content: [{ type: "text", text: "You are a support agent." }]
    })

    const withParts = [parts, ...decodedMessages]

    const { data, recorded } = ReplayTask.fromMessages({
      messages: withParts,
      tools: decodedTools,
      calls: { 2: { call } }
    })

    expect(data).not.toHaveProperty("system_prompt")
    expect(data.messages).toEqual(withParts)
    expect(data.key).toBe(TaskKey.of(Tool.hash(decodedTools), withParts.map(Message.hash)))
    expect(recorded.replies).toEqual([null, null, { reply: decodedMessages[1], call }, null, null])
  })

  it("keeps a leading string system message in place when systemPrompt is explicitly provided", () => {
    const explicit = "Override system instructions."
    const withLeading = [system, ...decodedMessages]

    const { data, recorded } = ReplayTask.fromMessages({
      messages: withLeading,
      tools: decodedTools,
      systemPrompt: explicit,
      calls: { 2: { call } }
    })

    expect(data.system_prompt).toBe(explicit)
    expect(data.messages).toEqual(withLeading)
    expect(data.key).toBe(
      TaskKey.of(
        Tool.hash(decodedTools),
        [{ role: "system" as const, content: explicit }, ...withLeading].map(Message.hash)
      )
    )
    expect(recorded.replies).toEqual([null, null, { reply: decodedMessages[1], call }, null, null])
  })

  it("uses an explicit key when provided and omits explicit undefined firstTokenMs in fromPath", () => {
    const explicitKey = TaskKey.TaskKey.make("a".repeat(32))

    const { data } = ReplayTask.fromMessages({ messages: decodedMessages, key: explicitKey })
    expect(data.key).toBe(explicitKey)

    const fromPathResult = ReplayTask.fromPath({
      key,
      group: Ids.TraceId.make("t_dummy"),
      workload: Ids.WorkloadId.make("wl_dummy"),
      sourcePromptVersion: undefined,
      model: served,
      tools: decodedTools,
      path: [system, ...decodedMessages].map((message, index) => ({
        message,
        reply: message,
        stored: index === 2 ? { call, firstTokenMs: undefined } : undefined
      }))
    })

    expect(fromPathResult.recorded.replies[1]).toEqual({ reply: decodedMessages[1], call })
    expect("firstTokenMs" in fromPathResult.recorded.replies[1]!).toBe(false)
  })
})

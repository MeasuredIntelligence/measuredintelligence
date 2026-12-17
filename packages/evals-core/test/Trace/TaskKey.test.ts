import { describe, expect, it } from "@effect/vitest"
import { Ids, Message, TaskKey, Tool } from "@measuredintelligence/evals-core"
import { message, tools as fixtureTools } from "@measuredintelligence/evals-core/fixtures/verifiers/messageHashes"

describe("TaskKey.of", () => {
  const tools = Tool.hash([])

  const path = ["system", "user", "assistant tool call", "tool", "assistant text"].map((name) =>
    Message.hash(message(name))
  )

  it("extends a path's key one message at a time, so every prefix's key is on the way", () => {
    for (let n = 0; n < path.length; n++) {
      expect(TaskKey.extend(TaskKey.of(tools, path.slice(0, n)), path[n]!)).toBe(
        TaskKey.of(tools, path.slice(0, n + 1))
      )
    }
  })

  it("changes with any message, their order, or the tool list", () => {
    const keys = [
      TaskKey.of(tools, path),
      TaskKey.of(tools, path.slice(0, -1)),
      TaskKey.of(tools, [...path.slice(0, -2), path.at(-1)!, path.at(-2)!]),
      TaskKey.of(Tool.hash(fixtureTools("one")), path),
      TaskKey.of(tools, [])
    ]

    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe("TaskKey.completionPoint", () => {
  const tools = Tool.hash([])

  const messages = ["user", "assistant tool call", "tool", "assistant text", "user", "assistant reasoning"].map(
    (name) => Message.hash(message(name))
  )

  const points = (path: ReadonlyArray<Ids.MessageHash>) =>
    path.flatMap((hash, i) =>
      i === 1 || i === 3 || i === 5
        ? [TaskKey.completionPoint(TaskKey.of(tools, path.slice(0, i)), hash)]
        : []
    )

  it("gives a path's points the same keys as the first points of a path that continues it", () => {
    const short = messages.slice(0, 4)
    expect(points(messages).slice(0, points(short).length)).toEqual(points(short))
  })
})

import { describe, expect, it } from "@effect/vitest"
import { Tool } from "@measuredintelligence/evals-core"
import { messageHashes, tools } from "@measuredintelligence/evals-core/fixtures/verifiers/messageHashes"

describe("Tool.hash", () => {
  it("matches verifiers' _tools_hash on every fixture tool list", () => {
    for (const entry of messageHashes.tools) {
      expect({ name: entry.name, hash: Tool.hash(entry.tools) }).toEqual({
        name: entry.name,
        hash: entry.tools_hash
      })
    }
  })

  it("ignores the order of a tool's keys but not the order of the tools", () => {
    const [a, b] = tools("nulls and extras")
    // SAFETY: the entries are `a`'s own, only in reverse order, so the object is still a `Tool`.
    const reversedKeys = Object.fromEntries(Object.entries(a).toReversed()) as Tool.Tool
    expect(Tool.hash([reversedKeys, b])).toBe(Tool.hash([a, b]))
    expect(Tool.hash([b, a])).not.toBe(Tool.hash([a, b]))
  })
})

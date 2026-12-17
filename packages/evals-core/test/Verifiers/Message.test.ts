import { describe, expect, it } from "@effect/vitest"
import { Message } from "@measuredintelligence/evals-core"
import { message, messageHashes } from "@measuredintelligence/evals-core/fixtures/verifiers/messageHashes"
import { Schema } from "effect"

describe("Message.hash", () => {
  it("matches verifiers' message_hash on every fixture message", () => {
    for (const pair of messageHashes.pairs) {
      expect({ name: pair.name, hash: Message.hash(pair.message) }).toEqual({
        name: pair.name,
        hash: pair.message_hash
      })
    }
  })

  it("distinguishes the role, the content's form, and a tool result's call", () => {
    const messages: ReadonlyArray<Message.Message> = [
      message("user"),
      { role: "system", content: "Where's order 123?" },
      message("user empty"),
      message("user empty parts"),
      Schema.decodeUnknownSync(Message.Tool)({ ...message("tool"), tool_call_id: "call_2" }),
      message("tool")
    ]

    const hashes = messages.map((m) => Message.hash(m))

    expect(new Set(hashes).size).toBe(hashes.length)
  })
})

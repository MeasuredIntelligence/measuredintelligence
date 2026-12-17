import { Ids, Message, Tool } from "@measuredintelligence/evals-core"
import { Schema } from "effect"
import json from "./message_hashes.json" with { type: "json" }

const MessageHashes = Schema.Struct({
  pairs: Schema.Array(Schema.Struct({ name: Schema.String, message: Message.Message, message_hash: Ids.MessageHash })),
  tools: Schema.Array(Schema.Struct({ name: Schema.String, tools: Schema.Array(Tool.Tool), tools_hash: Ids.ToolsHash }))
})

export const messageHashes = Schema.decodeUnknownSync(MessageHashes)(json)

export const message = (name: string): Message.Message => {
  const pair = messageHashes.pairs.find((p) => p.name === name)

  if (pair === undefined) throw new Error(`no fixture message named ${name}`)

  return pair.message
}

export const tools = (name: string): ReadonlyArray<Tool.Tool> => {
  const entry = messageHashes.tools.find((e) => e.name === name)

  if (entry === undefined) throw new Error(`no fixture tool list named ${name}`)

  return entry.tools
}

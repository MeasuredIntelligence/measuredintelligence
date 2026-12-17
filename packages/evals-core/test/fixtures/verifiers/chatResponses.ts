import { ChatCompletions, Message, Response } from "@measuredintelligence/evals-core"
import { Schema } from "effect"
import json from "./chat_responses.json" with { type: "json" }

const ChatResponses = Schema.Struct({
  streams: Schema.Array(Schema.Struct({
    name: Schema.String,
    events: Schema.Array(Schema.String),
    response: Response.Response,
    wire: ChatCompletions.Message
  })),
  completions: Schema.Array(Schema.Struct({
    name: Schema.String,
    completion: ChatCompletions.Completion,
    response: Response.Response,
    wire: ChatCompletions.Message
  })),
  messages: Schema.Array(Schema.Struct({
    name: Schema.String,
    message: Message.Message,
    wire: ChatCompletions.Message
  }))
})

export const chatResponses = Schema.decodeUnknownSync(ChatResponses)(json)

export const stream = (name: string) => {
  const found = chatResponses.streams.find((s) => s.name === name)

  if (found === undefined) throw new Error(`no fixture stream named ${name}`)

  return found
}

import { ChatCompletions, Ids, Message, MessageNode, Sampling, Tool } from "@measuredintelligence/evals-core"
import { Schema } from "effect"
import json from "./recording.json" with { type: "json" }

const Recording = Schema.Struct({
  requests: Schema.Array(Schema.Struct({
    name: Schema.String,
    body: ChatCompletions.Request,
    sampling: Sampling.Sampling,
    parsed: Schema.NullOr(Schema.Struct({
      messages: Schema.Array(Message.Message),
      tools: Schema.Array(Tool.Tool)
    }))
  })),
  graphs: Schema.Array(Schema.Struct({
    name: Schema.String,
    turns: Schema.Array(Schema.Struct({
      messages: Schema.Array(Message.Message),
      tools: Schema.Array(Tool.Tool),
      reply: Message.Assistant
    })),
    nodes: Schema.Array(MessageNode.MessageNode),
    tools: Schema.Array(Tool.Tool),
    leaves: Schema.Array(Ids.NodeId),
    branches: Schema.Array(Schema.Array(Message.Message))
  }))
})

export const recording = Schema.decodeUnknownSync(Recording)(json)

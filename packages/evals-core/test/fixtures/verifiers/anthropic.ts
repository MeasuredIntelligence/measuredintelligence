import { Message, Messages, Response, Sampling, Tool } from "@measuredintelligence/evals-core"
import { Schema } from "effect"
import requests from "./anthropic_requests.json" with { type: "json" }
import responses from "./anthropic_responses.json" with { type: "json" }

const AnthropicResponses = Schema.Struct({
  messages: Schema.Array(Schema.Struct({
    name: Schema.String,
    message: Messages.Message,
    response: Response.Response
  })),
  streams: Schema.Array(Schema.Struct({
    name: Schema.String,
    events: Schema.Array(Schema.String),
    response: Response.Response
  }))
})

const AnthropicRequests = Schema.Struct({
  requests: Schema.Array(Schema.Struct({
    name: Schema.String,
    body: Messages.Request,
    sampling: Sampling.Sampling,
    parsed: Schema.NullOr(Schema.Struct({
      messages: Schema.Array(Message.Message),
      tools: Schema.Array(Tool.Tool)
    }))
  }))
})

export const anthropicResponses = Schema.decodeUnknownSync(AnthropicResponses)(responses)

export const anthropicRequests = Schema.decodeUnknownSync(AnthropicRequests)(requests)

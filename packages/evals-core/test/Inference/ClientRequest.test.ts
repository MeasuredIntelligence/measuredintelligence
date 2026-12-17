import { describe, expect, it } from "@effect/vitest"
import { ChatCompletions, ClientRequest, Ids, ObservedResponse, Time, Tokens } from "@measuredintelligence/evals-core"
import { Result, Schema } from "effect"
import { Headers } from "effect/http"

const at = Time.EpochMillis.make(1_760_000_000_000)

describe("ClientRequest.chatRequestOf", () => {
  it("builds a Chat Completions request directly for a ModelId without requiring a supply", () => {
    const model = Ids.ModelId.make("dummy/haiku")

    const request = ClientRequest.chatRequestOf(
      model,
      { messages: [{ role: "user", content: "Hi" }], tools: [] },
      true
    )

    expect(request).toEqual({
      model: "dummy/haiku",
      messages: [{ role: "user", content: "Hi" }],
      stream: true
    })
  })
})

describe("ClientRequest.completionOf", () => {
  it("records the requested model on the call when no separate servedModel is given", () => {
    const model = Ids.ModelId.make("dummy/haiku")

    const clientRequest = ClientRequest.ClientRequest.cases.ChatCompletions.make({
      chat: ClientRequest.chatRequestOf(model, { messages: [{ role: "user", content: "Hi" }], tools: [] }, false)
    })

    const whole = Schema.decodeSync(ChatCompletions.Completion)({
      id: "gen-1",
      created: 1_760_000_000,
      model: "dummy/haiku",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Hello" } }],
      usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 }
    })

    const observed = ObservedResponse.finish(
      ObservedResponse.feed(
        ObservedResponse.start(200, at),
        ClientRequest.Event.cases.Whole.make({ completion: whole }),
        at
      ),
      "done",
      Time.EpochMillis.make(at + 1_000)
    )

    const completed = Result.getOrThrow(
      ClientRequest.completionOf({ model, clientRequest, observed, startedAt: at })
    )

    expect(completed.reply).toEqual({ role: "assistant", content: "Hello" })
    expect(completed.call.model).toBe("dummy/haiku")

    const servedModel = Ids.ModelId.make("provider/dummy-haiku-v1")

    const withServed = Result.getOrThrow(
      ClientRequest.completionOf({ model, servedModel, clientRequest, observed, startedAt: at })
    )

    expect(withServed.call.model).toBe("provider/dummy-haiku-v1")
  })
})

describe("ClientRequest.unreadError", () => {
  it("hides unread JSON bodies behind the status and excerpts plain-text bodies", () => {
    const jsonError = ClientRequest.unreadError(502, JSON.stringify({ secret: "raw upstream payload" }))
    const textError = ClientRequest.unreadError(503, `upstream down ${"x".repeat(300)}`)

    expect(jsonError).toEqual(ClientRequest.Event.cases.Failed.make({
      error: Schema.decodeSync(ChatCompletions.ErrorBody)({
        error: { message: "The model provider answered 502.", type: "upstream_error", code: "upstream_error" }
      })
    }))

    expect(textError).toEqual(ClientRequest.Event.cases.Failed.make({
      error: Schema.decodeSync(ChatCompletions.ErrorBody)({
        error: {
          message: `upstream down ${"x".repeat(186)}`,
          type: "upstream_error",
          code: "upstream_error"
        }
      })
    }))
  })
})

describe("ClientRequest.droppedOf", () => {
  it("reads dropped capabilities from the header and is empty when absent", () => {
    expect(ClientRequest.droppedOf(Headers.fromInput({
      [ClientRequest.DROPPED_HEADER]: "reasoning.effort, output.json, "
    }))).toEqual(["reasoning.effort", "output.json"])

    expect(ClientRequest.droppedOf(Headers.empty)).toEqual([])
  })
})

describe("Tokens.Reported", () => {
  it("decodes optional provider cost, generation id, and served-by metadata", () => {
    const decoded = Schema.decodeSync(Tokens.Reported)({
      providerCost: 0.0012,
      generationId: "gen-1",
      servedBy: "Dummy"
    })

    expect(decoded).toEqual({ providerCost: 0.0012, generationId: "gen-1", servedBy: "Dummy" })
  })
})

import { describe, expect, it } from "@effect/vitest"
import { Example, Export } from "@measuredintelligence/datasets-core"
import { ReplayTask, Tool } from "@measuredintelligence/evals-core"
import { Option, Result } from "effect"
import { run as runRefundExample } from "../../examples/refund.ts"

const lookup = Tool.Name.make("lookup_order")

const refund = Tool.Name.make("issue_refund")

const sampleInput: Example.Input = {
  system_prompt: "Refund only the unpaid balance.",
  tools: [
    { name: lookup, parameters: { type: "object", properties: { order_id: { type: "string" } } } },
    { name: refund, parameters: { type: "object", properties: { amount: { type: "number" } } } }
  ],
  messages: [
    { role: "user", content: "Refund ord_42 ($80 minus $30)." },
    {
      role: "assistant",
      content: null,
      reasoning_content: "First look up the order.",
      tool_calls: [{ id: "call_1", name: lookup, arguments: JSON.stringify({ order_id: "ord_42" }) }]
    },
    { role: "tool", tool_call_id: "call_1", content: "{\"remaining\":50}" },
    {
      role: "assistant",
      content: null,
      reasoning_content: "Remaining is 50.",
      tool_calls: [{ id: "call_2", name: refund, arguments: JSON.stringify({ amount: 50 }) }]
    }
  ],
  train: [ReplayTask.MessageIndex.make(3)]
}

describe("Export (messages and promptCompletion)", () => {
  it("supports reasoning modes none, target, and all across messages and promptCompletion", () => {
    const { example } = Result.getOrThrow(Example.prepare(sampleInput, Option.none()))

    const pcNone = Result.getOrThrow(Export.promptCompletion(example, "none"))
    expect(pcNone).toHaveLength(1)
    expect(pcNone[0]!.prompt[2]).not.toHaveProperty("reasoning_content")
    expect(pcNone[0]!.completion[0]).not.toHaveProperty("reasoning_content")
    expect(pcNone[0]!.completion[0].tool_calls?.[0]?.function.arguments).toBe("{\"amount\":50}")

    const pcObject = Result.getOrThrow(Export.promptCompletion(example, "target", "object"))
    expect(pcObject[0]!.prompt[2]).not.toHaveProperty("reasoning_content")
    expect(pcObject[0]!.completion[0].reasoning_content).toBe("Remaining is 50.")
    expect(pcObject[0]!.completion[0].tool_calls?.[0]?.function.arguments).toEqual({ amount: 50 })

    const pcAll = Result.getOrThrow(Export.promptCompletion(example, "all"))
    expect(pcAll[0]!.prompt[2]).toMatchObject({ reasoning_content: "First look up the order." })
    expect(pcAll[0]!.completion[0].reasoning_content).toBe("Remaining is 50.")

    const msgNone = Result.getOrThrow(Export.messages(example, "none"))
    expect(msgNone.messages).toHaveLength(5)
    expect(msgNone.messages[0]).toEqual({ role: "system", content: "Refund only the unpaid balance." })
    expect(msgNone.messages[2]).not.toHaveProperty("reasoning_content")
    expect(msgNone.messages[4]).not.toHaveProperty("reasoning_content")

    const msgTarget = Result.getOrThrow(Export.messages(example, "target"))
    expect(msgTarget.messages[2]).not.toHaveProperty("reasoning_content")
    expect(msgTarget.messages[4]).toMatchObject({ reasoning_content: "Remaining is 50." })

    const msgAll = Result.getOrThrow(Export.messages(example, "all"))
    expect(msgAll.messages[2]).toMatchObject({ reasoning_content: "First look up the order." })
    expect(msgAll.messages[4]).toMatchObject({ reasoning_content: "Remaining is 50." })
  })

  it("preserves multimodal content across both messages and promptCompletion adapters", () => {
    const multimodal = Result.getOrThrow(Example.prepare(
      {
        ...sampleInput,
        weight: Example.Weight.make(2),
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "See receipt" },
              { type: "image_url", image_url: { url: "https://example.test/r.png" } }
            ]
          },
          { role: "assistant", content: "Refunded $50." }
        ],
        train: [ReplayTask.MessageIndex.make(1)]
      },
      Option.none()
    ))

    expect(Result.isSuccess(Export.messages(multimodal.example))).toBe(true)
    expect(Result.isSuccess(Export.promptCompletion(multimodal.example))).toBe(true)
  })

  it("runs the standalone examples/refund.ts quickstart cleanly", () => {
    const output = runRefundExample()
    expect(output).toHaveLength(1)
    expect(output[0]!.promptCompletion).toHaveLength(1)
    expect(output[0]!.promptCompletion[0]!.completion[0].tool_calls?.[0]?.function).toEqual({
      name: "issue_refund",
      arguments: "{\"order_id\":\"ord_42\",\"amount\":50}"
    })
    expect(output[0]!.messages.messages).toHaveLength(5)
  })
})

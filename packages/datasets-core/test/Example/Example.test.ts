import { describe, expect, it } from "@effect/vitest"
import { Example } from "@measuredintelligence/datasets-core"
import { Ids, type ModelCall, ReplayTask, Tool } from "@measuredintelligence/evals-core"
import { Option, Result } from "effect"

const refund = Tool.Name.make("issue_refund")

const tools: ReadonlyArray<Tool.Tool> = [{
  name: refund,
  parameters: {
    type: "object",
    properties: { amount: { type: "number" } },
    required: ["amount"],
    additionalProperties: false
  }
}]

const baseInput: Example.Input = {
  system_prompt: "Refund only the unpaid balance.",
  tools,
  messages: [
    { role: "user", content: "Refund my $80 order with $30 already credited." },
    {
      role: "assistant",
      content: null,
      reasoning_content: "80 - 30 = 50",
      tool_calls: [{ id: "call_1", name: refund, arguments: JSON.stringify({ amount: 50 }) }]
    },
    { role: "tool", tool_call_id: "call_1", content: "{\"ok\":true}" },
    { role: "assistant", content: "Issued a $50 refund." }
  ],
  train: [ReplayTask.MessageIndex.make(1), ReplayTask.MessageIndex.make(3)]
}

describe("Example.prepare and Example.edit", () => {
  it("prepares valid examples, computes required analysis facts, and validates tool arguments strictly", () => {
    const prepared = Result.getOrThrow(Example.prepare(baseInput, Option.none()))

    expect(prepared.example.train).toEqual([1, 3])
    expect(prepared.facts.targets).toHaveLength(2)
    expect(prepared.facts.analysis.systems).toBe(1)
    expect(prepared.facts.analysis.issues).toEqual([])
    expect(prepared.facts.analysis.firstNonSystem).toBeDefined()

    const badArgs = Example.prepare(
      {
        ...baseInput,
        messages: [
          baseInput.messages[0]!,
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "call_1", name: refund, arguments: "[50]" }]
          }
        ],
        train: [ReplayTask.MessageIndex.make(1)]
      },
      Option.none()
    )

    expect(Result.isFailure(badArgs)).toBe(true)

    if (Result.isFailure(badArgs)) {
      expect(badArgs.failure).toEqual([{ reason: "invalidArguments", index: 1 }])
    }

    const imprecise = Example.prepare(
      {
        ...baseInput,
        messages: [
          baseInput.messages[0]!,
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "call_1", name: refund, arguments: "{\"amount\":9007199254740993}" }]
          }
        ],
        train: [ReplayTask.MessageIndex.make(1)]
      },
      Option.none()
    )

    expect(Result.isFailure(imprecise)).toBe(true)

    if (Result.isFailure(imprecise)) {
      expect(imprecise.failure).toEqual([{ reason: "invalidArguments", index: 1 }])
    }
  })

  it("supports custom named splits and configurable deterministic split ratios", () => {
    const custom = Example.Split.make("holdout_check")
    const assigned = Result.getOrThrow(Example.assign(Example.group(baseInput), Option.some(custom), Option.none()))
    expect(assigned).toBe(custom)

    const conflict = Example.assign(Example.group(baseInput), Option.some(Example.VAL), Option.some(Example.TRAIN))
    expect(conflict).toEqual(Result.fail({ reason: "splitConflict" }))

    const alwaysVal = Example.split(Example.Group.make("any-group"), 1)
    expect(alwaysVal).toBe("val")

    const alwaysTrain = Example.split(Example.Group.make("any-group"), 0)
    expect(alwaysTrain).toBe("train")
  })

  it("rejects failed or unfinished model targets until edited, and tracks edited state via tagged Edit", () => {
    const failedCall: ModelCall.ModelCall = {
      model: "openai/gpt-4o",
      error: { type: "TimeoutError", message: "timeout" },
      finish_reason: null
    }

    const failed = Example.prepare(baseInput, Option.none(), [{
      index: ReplayTask.MessageIndex.make(3),
      call: failedCall
    }])

    expect(failed).toEqual(Result.fail([{ reason: "failedTarget", index: 3 }]))

    const okCall: ModelCall.ModelCall = {
      model: "openai/gpt-4o",
      error: null,
      finish_reason: "stop"
    }

    const prepared = Result.getOrThrow(Example.prepare(baseInput, Option.none(), [{
      index: ReplayTask.MessageIndex.make(3),
      call: okCall
    }]))

    expect(prepared.facts.targets[1]!.edited).toBe(false)

    const patched = Result.getOrThrow(Example.edit(
      prepared,
      Example.Edit.cases.Patch.make({
        patch: {
          split: Example.VAL,
          replace: { "3": { content: "Issued a $50 refund to the original card." } }
        }
      })
    ))

    expect(patched.example.split).toBe("val")
    expect(patched.facts.targets[1]!.edited).toBe(true)

    const replaced = Result.getOrThrow(Example.edit(
      prepared,
      Example.Edit.cases.Replace.make({
        input: {
          ...baseInput,
          split: Example.Split.make("eval_dev")
        }
      })
    ))

    expect(replaced.example.split).toBe("eval_dev")
    expect(replaced.facts.targets[1]!.edited).toBe(false)
  })

  it("records tool schema warnings without rejecting the example", () => {
    const offSchema = Result.getOrThrow(Example.prepare(
      {
        ...baseInput,
        messages: [
          baseInput.messages[0]!,
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "call_1", name: refund, arguments: JSON.stringify({ amount: "fifty" }) }]
          }
        ],
        train: [ReplayTask.MessageIndex.make(1)]
      },
      Option.none()
    ))

    expect(offSchema.facts.analysis.issues).toEqual(["argumentsOffSchema"])
    expect(Example.labelHash("k", "v")).toMatch(/^[0-9a-f]{32}$/)
    expect(Example.finished({ model: Ids.ModelId.make("m/x"), error: null, finish_reason: "stop" })).toBe(true)
  })
})

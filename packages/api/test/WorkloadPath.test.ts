import { describe, expect, it } from "@effect/vitest"
import { Ids } from "@measuredintelligence/api"
import { Schema } from "effect"

describe("Ids.DatasetAddress and Ids.TasksetAddress", () => {
  it("round-trips valid workload/name addresses and rejects invalid ones", () => {
    const taskset = Schema.decodeSync(Ids.TasksetAddress)("support-agent/refunds")
    expect(taskset).toEqual({
      workload: Ids.WorkloadName.make("support-agent"),
      taskset: Ids.TasksetName.make("refunds")
    })
    expect(Schema.encodeSync(Ids.TasksetAddress)(taskset)).toBe("support-agent/refunds")

    const dataset = Schema.decodeSync(Ids.DatasetAddress)("support-agent/sft-v1")
    expect(dataset).toEqual({
      workload: Ids.WorkloadName.make("support-agent"),
      dataset: Ids.DatasetName.make("sft-v1")
    })
    expect(Schema.encodeSync(Ids.DatasetAddress)(dataset)).toBe("support-agent/sft-v1")

    for (const bad of ["support-agent", "support-agent/", "/sft", "a/b/c", "Support/sft"]) {
      expect(() => Schema.decodeSync(Ids.DatasetAddress)(bad)).toThrow()
      expect(() => Schema.decodeSync(Ids.TasksetAddress)(bad)).toThrow()
    }
  })
})

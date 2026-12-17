import { describe, expect, it } from "@effect/vitest"
import { TaskConfig } from "@measuredintelligence/evals-core"
import { Schema } from "effect"

const decode = Schema.decodeUnknownSync(TaskConfig.TaskConfig)

const encode = Schema.encodeSync(TaskConfig.TaskConfig)

const judge = { id: "equivalence", name: "equivalent", model: "openai/gpt-5.6-luna" }

describe("TaskConfig", () => {
  it("decodes verifiers' model_dump of a default config, and our sparse form, and encodes each back", () => {
    for (
      const config of [
        { judges: [], stops: {}, metrics: {}, rewards: {} },
        { rewards: { same_call: { fn: "match", weight: 1 } }, metrics: { match: { fn: "match" } }, judges: [judge] },
        {}
      ]
    ) {
      expect(encode(decode(config))).toEqual(config)
      expect(decode(structuredClone(decode(config)))).toEqual(decode(config))
    }
  })

  it("rejects a judge without an id, as verifiers' check_judges does", () => {
    expect(() => decode({ judges: [{ name: "equivalent", model: "m" }] })).toThrow(/needs an `id`/)
  })

  it("rejects two judges under one reward key, and accepts them under distinct names", () => {
    expect(() => decode({ judges: [{ id: "reference" }, { id: "reference" }] })).toThrow(/share the reward key/)
    expect(() => decode({ judges: [judge, { ...judge, model: "other" }] })).toThrow(/share the reward key/)
    expect(() => decode({ judges: [{ id: "reference" }, { id: "reference", name: "second" }] })).not.toThrow()
  })
})

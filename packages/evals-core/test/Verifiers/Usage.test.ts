import { describe, expect, it } from "@effect/vitest"
import { ChatCompletions, Usage } from "@measuredintelligence/evals-core"
import { chatResponses } from "@measuredintelligence/evals-core/fixtures/verifiers/chatResponses"
import { usageAggregates } from "@measuredintelligence/evals-core/fixtures/verifiers/usageAggregates"
import { Option, Schema } from "effect"

describe("Usage.fromOpenai", () => {
  it("matches verifiers' Usage.from_openai on every fixture completion's usage", () => {
    for (const { name, completion, response } of chatResponses.completions) {
      if (completion.usage == null) continue
      expect({ name, usage: Usage.fromOpenai(completion.usage) }).toEqual({ name, usage: response.usage })
    }
  })

  it("splits cached tokens out of prompt tokens, and leaves out what the provider didn't report", () => {
    expect(Usage.fromOpenai(
      Schema.decodeSync(ChatCompletions.Usage)({
        prompt_tokens: 100,
        completion_tokens: 7,
        prompt_tokens_details: { cached_tokens: 60 },
        completion_tokens_details: { reasoning_tokens: null }
      })
    )).toEqual({ prompt_tokens: 40, completion_tokens: 7, cached_input_tokens: 60 })
  })
})

describe("Usage.aggregate", () => {
  it("sums each fixture's usages as verifiers' Usage.aggregate does", () => {
    expect(usageAggregates.cases.length).toBeGreaterThan(0)

    for (const { name, usages, aggregate } of usageAggregates.cases) {
      expect({ name, aggregate: Usage.aggregate(usages) }).toEqual({ name, aggregate: Option.fromNullishOr(aggregate) })
    }
  })
})

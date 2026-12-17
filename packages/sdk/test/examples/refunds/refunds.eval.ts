// refunds.eval.ts
import { test } from "measuredintelligence/evals/vitest"
import { expect } from "vitest"
import { reply } from "./agent.ts"

test("over the limit", async ({ scenario }) => {
  const message = "I want my $340 back for order 1044, it never came."
  scenario.task({ prompt: message, answer: "escalate" })
  const answer = await reply(message, scenario.headers)
  const escalated = answer.includes("escalate")
  scenario.score("solved", escalated ? 1 : 0, `Expected it to escalate; it replied: ${answer}`)
  expect(escalated).toBe(true)
})

// script.ts
import { openRun } from "measuredintelligence/evals"
import { reply } from "./agent.ts"

const cases = [
  { id: "refunds/within-the-limit", message: "Please refund order 1042: $80, it arrived broken.", expected: "refund" },
  { id: "refunds/over-the-limit", message: "I want my $340 back for order 1044, it never came.", expected: "escalate" }
]

const run = await openRun({ workload: "support-agent", taskset: "refunds-scenarios" })

try {
  const reported: Array<Promise<void>> = []

  for (const { id, message, expected } of cases) {
    const scenario = run.scenario(id)
    const answer = await reply(message, scenario.headers)
    const solved = answer.includes(expected)

    reported.push(scenario.report({
      passed: solved,
      rewards: { solved: { score: solved ? 1 : 0 } },
      reasons: { solved: `Expected it to ${expected}; it replied: ${answer}` },
      task: { prompt: message, answer: expected }
    }))
  }

  await Promise.allSettled(reported)
} finally {
  await run.close()
}

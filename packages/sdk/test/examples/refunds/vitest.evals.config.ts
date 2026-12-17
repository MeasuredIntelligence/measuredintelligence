// vitest.evals.config.ts
import { evals } from "measuredintelligence/evals/vitest/config"
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: { include: ["**/*.eval.ts"], ...evals({ workload: "support-agent", taskset: "refunds-scenarios" }) }
})

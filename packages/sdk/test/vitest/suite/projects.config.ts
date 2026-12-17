import * as path from "node:path"
import { defineConfig } from "vitest/config"

const setup = path.join(import.meta.dirname, "../../../src/vitest/Setup.ts")

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "outcomes",
          include: ["outcomes.suite.ts"],
          globalSetup: [setup],
          provide: { measuredEvals: { workload: "support-agent", taskset: "outcomes" } }
        }
      },
      {
        test: {
          name: "calls",
          include: ["calls.suite.ts"],
          globalSetup: [setup],
          provide: { measuredEvals: { workload: "support-agent", taskset: "calls" } }
        }
      }
    ]
  }
})

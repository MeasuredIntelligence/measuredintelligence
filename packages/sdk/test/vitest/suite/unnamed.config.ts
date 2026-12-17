import * as path from "node:path"
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["outcomes.suite.ts"],
    globalSetup: [path.join(import.meta.dirname, "../../../src/vitest/Setup.ts")]
  }
})

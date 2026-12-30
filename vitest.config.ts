import * as path from "node:path"
import { configDefaults, defineConfig, mergeConfig, type ViteUserConfig } from "vitest/config"

const exclude = [
  "**/node_modules/**",
  "**/.tsbuild/**",
  "**/dist/**"
]

const shared: ViteUserConfig = {
  test: {
    exclude,
    setupFiles: [path.join(import.meta.dirname, "vitest.setup.ts")],
    include: ["test/**/*.test.ts"]
  }
}

const project = (name: string, directory: string, config: ViteUserConfig = {}): ViteUserConfig =>
  mergeConfig(shared, mergeConfig({ root: path.join(import.meta.dirname, directory), test: { name } }, config))

const config: ViteUserConfig = {
  test: {
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      "**/bun.lock",
      "**/tsconfig*.json",
      "**/vitest.setup.*",
      "**/fixtures/**",
      "**/packages/sdk/test/examples/**"
    ],
    projects: [
      project("@measuredintelligence/evals-core", "packages/evals-core"),
      project("@measuredintelligence/datasets-core", "packages/datasets-core"),
      project("@measuredintelligence/ingest-core", "packages/ingest-core"),
      project("@measuredintelligence/api", "packages/api"),
      project("measuredintelligence", "packages/sdk", { test: { testTimeout: 30_000 } })
    ]
  }
}

if (!process.env.CI && config.test) {
  config.test.maxWorkers = 4
}

export default defineConfig(config)

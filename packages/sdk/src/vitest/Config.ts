/**
 * `measuredintelligence/evals/vitest/config`: what a Vitest project's config holds to report its suite to Measured
 * Intelligence, its setup and the suite it names, in one line. The suite's config is its own, apart from the unit
 * tests', run with `vitest run --config vitest.evals.config.ts`:
 *
 * ```ts
 * import { evals } from "measuredintelligence/evals/vitest/config"
 * import { defineConfig } from "vitest/config"
 *
 * export default defineConfig({
 *   test: { include: ["**\/*.eval.ts"], ...evals({ workload: "support-agent", taskset: "refunds" }) }
 * })
 * ```
 *
 * Each project of a config that runs several suites spreads its own. Spread into the unit tests' config, its
 * `globalSetup` and `provide` would replace theirs, and every unit run would open a run.
 */
import type * as Suite from "../Suite.ts"
import "./Provided.ts"

/** A project's `globalSetup`, which opens and closes its run, and the suite it `provide`s that setup. */
export interface Reporting {
  readonly globalSetup: Array<string>
  readonly provide: { readonly measuredEvals: Suite.Opening }
}

/** The config that reports a project's tests as `suite`'s scenarios: spread it into the project's `test`. */
export const evals = (suite: Suite.Opening): Reporting => ({
  globalSetup: ["measuredintelligence/evals/vitest/setup"],
  provide: { measuredEvals: suite }
})

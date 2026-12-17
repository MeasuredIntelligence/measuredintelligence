/**
 * What a Vitest project's setup and its workers hand each other through Vitest's `provide` and `inject`: the suite its
 * config names (`Config.ts`), and the run its setup opened. Declared on Vitest's `ProvidedContext`, so a config naming
 * the suite type-checks. Each module that reads or writes them imports this one, so the declarations the package ships
 * carry it.
 */
import type * as Suite from "../Suite.ts"

/** The run a project's setup opened, as its workers report to it: the run its calls' header names, and the report API. */
interface Opened {
  readonly run: string
  readonly workload: string
  readonly model: string
  readonly url: string
}

declare module "vitest" {
  export interface ProvidedContext {
    /**
     * The suite a project reports, which its config names beside its setup:
     * `provide: { measuredEvals: { workload: "support-agent", taskset: "refunds" } }`.
     */
    measuredEvals: Suite.Opening
    /** The run the project's setup opened. */
    measuredEvalsRun: Opened
  }
}

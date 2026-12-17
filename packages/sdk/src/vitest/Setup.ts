/**
 * A Vitest project's `globalSetup`, `measuredintelligence/evals/vitest/setup`: opens the run of the suite the
 * project's config names (`provide: { measuredEvals: { workload, taskset } }`, which `evals()` from
 * `measuredintelligence/evals/vitest/config` writes), hands it to the project's workers, and closes it once they are
 * done. It runs once per project in each Vitest process, so each project of an invocation opens a run of its own suite,
 * and the shards of one on several CI machines open the same run by their CI's key (`openRun`'s `key`). In watch mode,
 * each rerun of the project's tests is a run of its own: the last is closed and another opened before the rerun starts.
 */
import { Option } from "effect"
import type { TestProject } from "vitest/node"
import * as Environment from "../Environment.ts"
import { openRun, type Run } from "../index.ts"
import { ReportError } from "../ReportError.ts"
import type { Opening } from "../Suite.ts"
import "./Provided.ts"

/** Opens the project's run, before any of its tests runs: a run that can't be opened fails the suite. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const suite: Opening | undefined = project.getProvidedContext().measuredEvals

  if (suite === undefined) {
    throw new ReportError({
      message: "Name the suite this project reports in its Vitest config: `test: { ...evals({ workload: " +
        "\"<workload>\", taskset: \"<taskset>\" }) }`, with `evals` from `measuredintelligence/evals/vitest/config`."
    })
  }

  const found = Environment.endpoint(process.env, {})

  if (Option.isNone(found)) throw new ReportError({ message: Environment.MISSING_KEY })
  const endpoint = found.value

  const open = async (): Promise<Run> => {
    const run = await openRun(suite)
    project.provide("measuredEvalsRun", { run: run.id, workload: suite.workload, model: run.model, url: endpoint.url })

    return run
  }

  let run = await open()

  project.vitest.onTestsRerun(async (specifications) => {
    if (!specifications.some((specification) => specification.project.name === project.name)) return

    await run.close()
    run = await open()
  })

  return () => run.close()
}

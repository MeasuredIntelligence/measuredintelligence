/**
 * What a suite hands the SDK: what it names when it opens a run, and what it reports of a scenario. Plain types,
 * importing nothing, so the declarations the package ships name no module outside it.
 */

/** What a suite names when it opens a run. */
export interface Opening {
  /** The workload the suite's agent serves, which must exist. */
  readonly workload: string
  /** The suite's taskset, which its first run creates. */
  readonly taskset: string
  /** Any model of the workload's pool. Left out, the workload's primary as the run opens. */
  readonly model?: string | undefined
  /** The run's labels, such as the commit and branch it ran at. */
  readonly labels?: Readonly<Record<string, string>> | undefined
  /**
   * The key the suite's processes share the run by: each opening it with the same key, taskset and model opens the
   * same run, which completes once each has closed it. Left out, the run is this opener's alone.
   */
  readonly key?: string | undefined
  /** Where the suite runs: `ci`, or `local` for anywhere else. */
  readonly source?: string | undefined
}

/** What a run of a scenario may be given: the agent's own session id, which its calls send, for one minted for it. */
export interface ScenarioOptions {
  readonly session?: string | undefined
}

/** A JSON value, as a scenario's task holds one. */
export type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json }

/** One reward: a score from 0 (fails) to 1 (passes), and its weight, 1 when absent, from 0 to 1000. */
export interface Reward {
  readonly score: number
  readonly weight?: number
}

/**
 * What a suite reports of one run of a scenario. A suite that scores on another scale divides by it: a score out of 10
 * is reported as a tenth of it. What else it measures goes in `metrics`, which has no bound.
 */
export interface Result {
  /** The suite's own verdict on the scenario. */
  readonly passed?: boolean | undefined
  /** Each reward by its name; `null` for one that didn't run. */
  readonly rewards?: Readonly<Record<string, Reward | null>> | undefined
  readonly metrics?: Readonly<Record<string, number | null>> | undefined
  /** Why each score was given, by the name of its reward or metric. */
  readonly reasons?: Readonly<Record<string, string>> | undefined
  /** The scenario's task, as verifiers' `TaskData` holds one: its prompt, what it expects, and any keys of the suite's. */
  readonly task?: { readonly [key: string]: Json } | undefined
  /** Each judge exchange behind the scores, as verifiers records one. */
  readonly judgeCalls?: ReadonlyArray<Json> | undefined
  /** What failed while the scenario ran. */
  readonly errors?: ReadonlyArray<{ readonly type: string; readonly message: string }> | undefined
}

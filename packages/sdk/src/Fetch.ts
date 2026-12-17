/**
 * `fetch` with the current scenario's headers, for an agent whose model client is built once, at module scope, rather
 * than once per scenario: build it with this `fetch`, and each call carries the headers of the scenario running it.
 *
 * The current scenario is held in an `AsyncLocalStorage`, so it follows the async calls made within it, and two
 * scenarios running at once each see their own. A script's scenario runs its agent within `scenario.run(fn)`
 * ({@link within}); a Vitest test's `scenario` fixture enters it for the test ({@link enter}).
 */
import { AsyncLocalStorage } from "node:async_hooks"

/** The current scenario's headers, until its test ends: a scenario's store outlives it in the contexts it entered. */
interface Current {
  headers: Readonly<Record<string, string>> | undefined
}

const current = new AsyncLocalStorage<Current>()

/** Runs `fn` with `headers` the current scenario's, in it and in every async call it makes. */
export const within = <A>(headers: Readonly<Record<string, string>>, fn: () => A): A => current.run({ headers }, fn)

/**
 * Makes `headers` the current scenario's for the rest of the caller's async context, and answers what ends it. Vitest
 * runs a test in the context its fixtures were set up in, not within them, so a fixture can't wrap the test in
 * {@link within}; and an `aroundEach` hook registered where the fixture is declared holds only in the first file a
 * worker runs once Vitest doesn't isolate files (`isolate: false`).
 */
export const enter = (headers: Readonly<Record<string, string>>): () => void => {
  const entered: Current = { headers }
  current.enterWith(entered)

  return () => {
    entered.headers = undefined
  }
}

/**
 * `globalThis.fetch`, with the current scenario's headers added to the request's. Rejects outside a scenario: a call
 * without them would be recorded as production, not as the run's.
 */
// oxlint-disable-next-line ambral/no-undefined-in-signatures -- public API, called as `globalThis.fetch` is
export const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const headers = current.getStore()?.headers

  if (headers === undefined) {
    return Promise.reject(
      new Error(
        "Measured Intelligence's fetch was called outside a scenario: call it within `scenario.run(…)`, or from a " +
          "test of `measuredintelligence/evals/vitest`, whose `scenario` gives the call its headers."
      )
    )
  }

  const merged = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))

  for (const [name, value] of Object.entries(headers)) merged.set(name, value)

  return globalThis.fetch(input, { ...init, headers: merged })
}

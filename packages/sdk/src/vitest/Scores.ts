import { Match, Option, Schema } from "effect"
import type * as Suite from "../Suite.ts"

interface TestError {
  readonly name?: string | undefined
  readonly message: string
}

export interface Given {
  readonly score: number
  readonly reason?: string | undefined
}

export interface Attempt {
  readonly state: string | undefined
  readonly errors: ReadonlyArray<TestError>
  // Vitest 5.0 keeps adding each retry's and repeat's errors to `task.result.errors`.
  // TODO(vitest 5.1.0) read each attempt's own errors from `TestCase.attempts()` (vitest-dev/vitest#11232).
  readonly seen: number
  readonly meta: object
  readonly scores: ReadonlyMap<string, Given>
}

const EvalMeta = Schema.Struct({
  eval: Schema.Struct({
    scores: Schema.Array(Schema.Struct({
      name: Schema.String,
      score: Schema.NullOr(Schema.Finite),
      metadata: Schema.optional(Schema.Struct({ rationale: Schema.optional(Schema.String) }))
    }))
  })
})

const evalMetaOf = Schema.decodeUnknownOption(EvalMeta)

export const resultOf = (attempt: Attempt): Option.Option<Suite.Result> => {
  const passed = Match.value(attempt.state).pipe(
    Match.when("pass", () => true),
    Match.when("fail", () => false),
    Match.orElse(() => undefined)
  )

  if (passed === undefined) return Option.none()

  const judged = Option.match(evalMetaOf(attempt.meta), {
    onNone: () => [],
    onSome: ({ eval: { scores } }) =>
      scores.map(({ metadata, name, score }) => ({ name, score, reason: metadata?.rationale }))
  })

  const given = [...attempt.scores].map(([name, { reason, score }]) => ({ name, score, reason }))
  const scores = [...judged, ...given]

  const reasons = scores.flatMap(({ name, reason }): Array<[string, string]> =>
    reason === undefined ? [] : [[name, reason]]
  )

  return Option.some({
    passed,
    rewards: Object.fromEntries(scores.map(({ name, score }) => [name, score === null ? null : { score }])),
    reasons: Object.fromEntries(reasons),
    errors: attempt.errors.slice(attempt.seen).map(({ message, name }) => ({ type: name ?? "Error", message }))
  })
}

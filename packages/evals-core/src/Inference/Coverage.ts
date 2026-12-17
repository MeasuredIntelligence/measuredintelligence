import { Array as Arr, Equal, Option, Record, type Schema } from "effect"

type Rule = "covered" | "uncovered" | { readonly coveredAt: ReadonlyArray<Schema.Json> }

export type Rules = Readonly<Record<string, Rule>>

const nameIfUncovered = (key: string, rule: Rule, value: Schema.Json): Option.Option<string> => {
  if (rule === "covered") return Option.none()

  if (rule === "uncovered") return Option.some(key)

  return rule.coveredAt.some((covered) => Equal.equals(covered, value))
    ? Option.none()
    : Option.some(`${key}: ${JSON.stringify(value)}`)
}

export const uncoveredKeys = (
  rules: Rules,
  request: { readonly [key: string]: Schema.Json }
): ReadonlyArray<string> =>
  Record.toEntries(rules).flatMap(([key, rule]) =>
    Arr.fromOption(
      Option.flatMap(Option.fromNullishOr(request[key]), (value) => nameIfUncovered(key, rule, value))
    )
  )

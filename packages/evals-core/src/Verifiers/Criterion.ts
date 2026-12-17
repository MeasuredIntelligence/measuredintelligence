/**
 * Mirror of verifiers' `Criterion` (`verifiers/v1/judges/rubric.py:60`). {@link normalizeChoice} ports
 * `normalize_choice` (`rubric.py:38`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { Schema } from "effect"

const Name = Schema.String.pipe(Schema.brand("CriterionName")).annotate({ identifier: "CriterionName" })

export const Text = Schema.String.pipe(Schema.brand("CriterionText")).annotate({ identifier: "CriterionText" })

export type Text = typeof Text.Type

export const Choice = Schema.String.pipe(Schema.brand("CriterionChoice")).annotate({ identifier: "CriterionChoice" })

export type Choice = typeof Choice.Type

export const Choices = Schema.Array(Choice).check(Schema.isMinLength(2), Schema.isUnique())

export const Criterion = Schema.Struct({
  name: Name,
  text: Text,
  weight: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  choices: Schema.optionalKey(Choices)
}).annotate({ identifier: "Criterion" })

export type Criterion = typeof Criterion.Type

export const normalizeChoice = (choice: string, choices: ReadonlyArray<string>): number =>
  choices.indexOf(choice) / (choices.length - 1)

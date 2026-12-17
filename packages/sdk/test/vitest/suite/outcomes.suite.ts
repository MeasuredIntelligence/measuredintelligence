import { expect } from "vitest"
import { test } from "../../../src/vitest/Test.ts"

test("passes", ({ scenario }) => {
  scenario.task({ prompt: "Refund order 1044: $340, it never came.", answer: "escalate" })
  scenario.score("solved", 1, "Escalated as the policy requires.")
})

test("fails", () => {
  expect("refunded").toBe("escalated")
})

let tries = 0

test("passes on its third try", { retry: 2 }, () => {
  tries++

  if (tries < 3) throw new Error(`try ${tries} failed`)
})

let repeats = 0

test("fails its first repeat", { repeats: 2 }, () => {
  repeats++

  if (repeats === 1) throw new Error("the first repeat failed")
})

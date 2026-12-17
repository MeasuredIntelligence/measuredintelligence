import { Schema } from "effect"
import { expect } from "vitest"
import { fetch } from "../../../src/index.ts"
import { test } from "../../../src/vitest/Test.ts"

const Answer = Schema.Struct({ session: Schema.String })

let started = 0

let release = () => {}

const both = new Promise<void>((resolve) => {
  release = resolve
})

const call = async (): Promise<string> => {
  started++

  if (started === 2) release()

  await both
  const response = await fetch(`${process.env["MEASURED_URL"]}/gateway/v1/messages`, { method: "POST" })

  return Schema.decodeUnknownSync(Answer)(await response.json()).session
}

test.concurrent("calls first", async ({ scenario }) => {
  expect(await call()).toBe(scenario.session)
})

test.concurrent("calls second", async ({ scenario }) => {
  expect(await call()).toBe(scenario.session)
})

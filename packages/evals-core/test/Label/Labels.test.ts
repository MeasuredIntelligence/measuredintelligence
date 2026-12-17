import { describe, expect, it } from "@effect/vitest"
import { Labels } from "@measuredintelligence/evals-core"
import { Result, Schema } from "effect"

const decodeLabels = Schema.decodeUnknownResult(Labels.Labels)

const decode = (labels: Readonly<Record<string, string>>) => decodeLabels(labels, { onExcessProperty: "error" })

describe("Labels", () => {
  it("accepts a bare tag, and refuses a key spelled unlike a workload's name and a value holding `,` or `=`", () => {
    expect(Result.isSuccess(decode({ env: "prod", beta: "", "ci.run_4": "a-B 1.2:3/4@5+6" }))).toBe(true)

    for (const refused of [{ Env: "prod" }, { "-env": "prod" }, { "": "x" }, { env: "a,b" }, { env: "a=b" }]) {
      expect(Result.isFailure(decode(refused)), JSON.stringify(refused)).toBe(true)
    }

    expect(Result.isFailure(decode({ env: "x".repeat(129) }))).toBe(true)
    expect(Result.isSuccess(decode({ env: "x".repeat(128), team: "on call" }))).toBe(true)
  })

  it("refuses a value starting or ending with a space", () => {
    for (const value of [" prod", "prod ", " "]) {
      expect(Result.isFailure(decode({ env: value })), JSON.stringify(value)).toBe(true)
    }
  })
})

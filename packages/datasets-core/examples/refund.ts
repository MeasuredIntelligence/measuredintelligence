import { Example, Export } from "@measuredintelligence/datasets-core"
import { Option, Result, Schema } from "effect"
import * as fs from "node:fs"
import * as path from "node:path"

const file = path.join(import.meta.dirname, "refund.jsonl")

const decodeInput = Schema.decodeUnknownSync(Schema.fromJsonString(Example.Input))

export const run = () => {
  const lines = fs.readFileSync(file, "utf8").trim().split("\n")

  return lines.map((line) => {
    const input = decodeInput(line)
    const prepared = Result.getOrThrow(Example.prepare(input, Option.none()))
    const messages = Result.getOrThrow(Export.messages(prepared.example))
    const promptCompletion = Result.getOrThrow(Export.promptCompletion(prepared.example))

    return { prepared, messages, promptCompletion }
  })
}

if (import.meta.main) {
  for (const { prepared } of run()) {
    process.stdout.write(`${JSON.stringify(prepared.example)}\n`)
  }
}

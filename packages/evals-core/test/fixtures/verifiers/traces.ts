import { readFileSync } from "node:fs"

export const tracesText = readFileSync(new URL("./traces.jsonl", import.meta.url), "utf8")

export const offlineTracesText = readFileSync(new URL("./offline/traces.jsonl", import.meta.url), "utf8")

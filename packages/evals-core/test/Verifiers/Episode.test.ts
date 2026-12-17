import { describe, expect, it } from "@effect/vitest"
import { Episode, Message, Tool, Trace } from "@measuredintelligence/evals-core"
import {
  offlineTracesText as offlineText,
  tracesText
} from "@measuredintelligence/evals-core/fixtures/verifiers/traces"
import { Schema } from "effect"
import records from "../fixtures/verifiers/records.json" with { type: "json" }

const lines: ReadonlyArray<unknown> = tracesText.split("\n").filter((line) => line.trim() !== "").map((line) =>
  JSON.parse(line)
)

const decode = Schema.decodeUnknownSync(Episode.Episode)

const encode = Schema.encodeSync(Episode.Episode)

const episodes = lines.map((line) => decode(line))

const traces = episodes.flatMap((episode) => episode.traces ?? [])

describe("Episode", () => {
  it("decodes every line of verifiers' traces.jsonl and encodes it back unchanged", () => {
    expect(lines.length).toBeGreaterThan(0)

    for (const line of lines) expect(encode(decode(line))).toStrictEqual(line)
  })

  it("decodes and encodes back unchanged each episode of an eval whose agent seat calls the Gateway", () => {
    const offline = offlineText.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line))
    expect(offline.length).toBeGreaterThan(0)

    for (const line of offline) expect(encode(decode(line))).toStrictEqual(line)
  })

  it("survives structuredClone (queues, DO RPC)", () => {
    for (const episode of episodes) expect(decode(structuredClone(episode))).toEqual(episode)
  })

  it("rejects a policy span that ends before it starts", () => {
    const train = episodes.map((episode) => encode(episode)).find((episode) => episode.run?.type === "train")
    expect(train).toBeDefined()
    const run = { type: "train", id: "r", work: { type: "train", step: 1, policy: { start: 3, end: 2 } } }
    expect(() => decode({ ...train, run })).toThrow(/at least its start/)
  })
})

describe("verifiers' own records", () => {
  it("decodes each Trace.to_record, which writes null for a field left None, and encodes it back unchanged", () => {
    expect(records.traces.some((trace) => trace.root_reply === null)).toBe(true)

    for (const record of records.traces) {
      expect(Schema.encodeSync(Trace.Trace)(Schema.decodeUnknownSync(Trace.Trace)(record))).toStrictEqual(record)
    }
  })
})

describe("Trace", () => {
  it("rejects a trace of another schema version rather than misreading it", () => {
    const trace = Schema.encodeSync(Trace.Trace)(traces[0]!)
    expect(() => Schema.decodeUnknownSync(Trace.Trace)({ ...trace, version: Trace.VERSION + 1 })).toThrow()
  })

  it("keeps a task's own fields on its data", () => {
    const data = traces[0]!.task.data
    expect(Object.keys(data)).toEqual(expect.arrayContaining(["messages", "tools", "group"]))
  })

  it("dedupes like verifiers: no two children of a node, and no two roots with the same tools, hash equal", () => {
    for (const trace of traces) {
      const nodes = trace.nodes ?? []

      const keys = nodes.map((node, id) => {
        expect(node.parent ?? -1).toBeLessThan(id)
        const tools = node.parent === undefined || node.parent === null ? Tool.hash(node.tools ?? []) : null

        return `${node.parent ?? "root"}:${tools}:${Message.hash(node.message)}`
      })

      expect(new Set(keys).size).toBe(keys.length)
    }
  })

  it("totals its weighted rewards that ran, and never its metrics", () => {
    const trace = traces[0]!

    const scored: Trace.Trace = {
      ...trace,
      rewards: Schema.decodeSync(Trace.Rewards)({ a: { score: 0.5, weight: 2 }, b: { score: 1 }, skipped: null }),
      metrics: Schema.decodeSync(Trace.Metrics)({ m: 5 })
    }

    expect(Trace.reward(scored)).toBe(2)
    expect(Trace.reward({ ...trace, rewards: {} })).toBe(0)
  })
})

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "@effect/vitest"
import { Errors, Ids } from "@measuredintelligence/api/report"
import { Effect, Fiber, Option, Redacted, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import * as Ambral from "../src/Ambral.ts"
import { fetch, openRun } from "../src/index.ts"

const run = "00000043-0000-4000-8000-000000000000"

const opener = "00000044-0000-4000-8000-000000000000"

const Sent = Schema.Struct({ reports: Schema.Array(Schema.Struct({ session: Schema.String, task: Schema.Json })) })

// Effect reads `globalThis.fetch` once, the first time a client sends, so `fetch` is stood in for once, for the file,
// and each test sets what it answers
// (https://github.com/Effect-TS/effect/blob/effect%404.1.4/packages/effect/src/http/FetchHttpClient.ts#L35-L37,
// https://github.com/Effect-TS/effect/blob/effect%404.1.4/packages/effect/src/Context.ts#L1089-L1096).
let answer: (request: Request) => Response | Promise<Response> = () => Response.error()

const answering = (status: number, body: Schema.Json) => {
  const sent: Array<Request> = []

  answer = (request) => {
    sent.push(request)

    return Response.json(body, { status })
  }

  return sent
}

beforeAll(() => {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => answer(new Request(input, init)))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe("openRun", () => {
  it("takes the key and Measured Intelligence's address from MEASURED_API_KEY and MEASURED_URL when the code names neither", async () => {
    vi.stubEnv("MEASURED_API_KEY", "dummy-env-key")
    vi.stubEnv("MEASURED_URL", "https://measured.dummy.test")
    const sent = answering(200, { run, model: "dummy/model", opener })

    const opened = await openRun({ workload: "support-agent", taskset: "refunds" })

    expect({ id: opened.id, model: opened.model }).toEqual({ id: run, model: "dummy/model" })
    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      "POST https://measured.dummy.test/api/report/v1/runs"
    ])
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer dummy-env-key")
    expect(await sent[0]?.json()).toEqual({
      taskset: "support-agent/refunds",
      key: expect.any(String),
      source: expect.stringMatching(/^(ci|local)$/)
    })
  })

  it("falls back to legacy AMBRAL_API_KEY and AMBRAL_URL when MEASURED_ equivalents are unset", async () => {
    vi.stubEnv("MEASURED_API_KEY", "")
    vi.stubEnv("MEASURED_URL", "")
    vi.stubEnv("AMBRAL_API_KEY", "dummy-legacy-key")
    vi.stubEnv("AMBRAL_URL", "https://legacy.dummy.test")
    const sent = answering(200, { run, model: "dummy/model", opener })

    await openRun({ workload: "support-agent", taskset: "refunds" })

    expect(sent.map(({ url }) => url)).toEqual(["https://legacy.dummy.test/api/report/v1/runs"])
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer dummy-legacy-key")
  })

  it("opens the run on the model, under the key and from the source MEASURED_EVAL_ variables name", async () => {
    vi.stubEnv("MEASURED_API_KEY", "dummy-env-key")
    vi.stubEnv("MEASURED_EVAL_MODEL", "dummy/env-model")
    vi.stubEnv("MEASURED_EVAL_KEY", "dummy-invocation")
    vi.stubEnv("MEASURED_EVAL_SOURCE", "ci")
    const sent = answering(200, { run, model: "dummy/env-model", opener })

    await openRun({ workload: "support-agent", taskset: "refunds" })
    await openRun({ workload: "support-agent", taskset: "refunds", model: "dummy/code-model", source: "local" })

    expect(await Promise.all(sent.map((request) => request.json()))).toEqual([
      { taskset: "support-agent/refunds", model: "dummy/env-model", key: "dummy-invocation", source: "ci" },
      { taskset: "support-agent/refunds", model: "dummy/code-model", key: "dummy-invocation", source: "local" }
    ])
  })

  it("reaches measured.dev when MEASURED_URL names nowhere, and takes what the code names over the environment", async () => {
    vi.stubEnv("MEASURED_API_KEY", "dummy-env-key")
    vi.stubEnv("MEASURED_URL", "")
    vi.stubEnv("AMBRAL_URL", "")
    const sent = answering(200, { run, model: "dummy/model", opener })

    await openRun({ workload: "support-agent", taskset: "refunds" })
    await openRun({ workload: "support-agent", taskset: "refunds", apiKey: "dummy-code-key", url: "http://local.test" })

    expect(sent.map(({ url }) => url)).toEqual([
      "https://measured.dev/api/report/v1/runs",
      "http://local.test/api/report/v1/runs"
    ])
    expect(sent.map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer dummy-env-key",
      "Bearer dummy-code-key"
    ])
  })

  it("sends a scenario's headers on each call its run(fn) makes through fetch, and on none outside it", async () => {
    vi.stubEnv("MEASURED_API_KEY", "dummy-env-key")
    const sent = answering(200, { run, model: "dummy/model", opener })
    const opened = await openRun({ workload: "support-agent", taskset: "refunds" })
    const scenario = opened.scenario("refunds/a", { session: "dummy-agent-session" })

    const answered = await scenario.run(async () => {
      await fetch("https://gateway.dummy.test/v1/messages", { method: "POST" })

      return "dummy answer"
    })

    expect(answered).toBe("dummy answer")
    expect(Object.fromEntries(sent.at(-1)?.headers ?? [])).toEqual(scenario.headers)
    await expect(fetch("https://gateway.dummy.test/v1/messages")).rejects.toThrow("outside a scenario")
  })

  it("rejects without a key before it sends anything, and with a refusal's sentence", async () => {
    vi.stubEnv("MEASURED_API_KEY", "")
    vi.stubEnv("AMBRAL_API_KEY", "")
    const unsent = answering(200, { run, model: "dummy/model", opener })

    await expect(openRun({ workload: "support-agent", taskset: "refunds" })).rejects.toThrow("MEASURED_API_KEY")
    expect(unsent).toEqual([])

    vi.stubEnv("MEASURED_API_KEY", "dummy-env-key")
    answering(
      404,
      Schema.encodeSync(Errors.WorkloadNotFound)(
        new Errors.WorkloadNotFound({ workload: Ids.WorkloadName.make("missing-agent") })
      )
    )

    await expect(openRun({ workload: "missing-agent", taskset: "refunds" })).rejects.toThrow(
      "measured workloads create missing-agent"
    )
  })

  it.effect("sends a scenario's task once, then its id alone while it is the same", () =>
    Effect.gen(function*() {
      const tasks: Array<Schema.Json> = []

      answer = async (request) => {
        if (request.url.endsWith("/runs")) return Response.json({ run, model: "dummy/model", opener })

        if (request.url.endsWith("/close")) return Response.json({})

        const { reports } = Schema.decodeUnknownSync(Sent)(await request.json())

        tasks.push(...reports.map(({ task }) => task))

        return Response.json({
          results: reports.map(({ session }, repeat) => ({ session, trace: "tr_0123456789abcdef", repeat }))
        })
      }

      const opened = yield* Ambral.open({
        workload: "support-agent",
        taskset: "refunds",
        apiKey: Redacted.make("dummy-key"),
        url: "http://local.test"
      })

      const task = { prompt: "dummy prompt" }

      for (const each of [task, task, { prompt: "a changed dummy prompt" }]) {
        const scenario = yield* opened.scenario("refunds/a", Option.none())
        const reported = yield* Effect.forkChild(scenario.report({ rewards: {}, task: each }))
        yield* TestClock.adjust(1_000)
        yield* Fiber.join(reported)
      }

      yield* opened.close

      expect(tasks).toEqual([
        { id: "refunds/a", prompt: "dummy prompt" },
        { id: "refunds/a" },
        { id: "refunds/a", prompt: "a changed dummy prompt" }
      ])
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)))

  it.effect("sends a close again after Ambral couldn't take it just now, and after it failed on the way", () =>
    Effect.gen(function*() {
      const unavailable = yield* Schema.encodeEffect(Errors.Unavailable)(new Errors.Unavailable())

      const answers = [
        Response.json(unavailable, { status: 503 }),
        Response.error(),
        Response.json({})
      ]

      const sent: Array<string> = []

      answer = (request) => {
        sent.push(new URL(request.url).pathname)

        return request.url.endsWith("/runs")
          ? Response.json({ run, model: "dummy/model", opener })
          : answers.shift() ?? Response.error()
      }

      const opened = yield* Ambral.open({
        workload: "support-agent",
        taskset: "refunds",
        apiKey: Redacted.make("dummy-key"),
        url: "http://local.test"
      })

      const closes = () => sent.filter((path) => path.endsWith("/close")).length
      const closing = yield* Effect.forkChild(opened.close)

      while (closes() < 3) yield* TestClock.adjust(1_000)

      yield* Fiber.join(closing)
      expect(closes()).toBe(3)
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)))
})

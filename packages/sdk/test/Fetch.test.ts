import { afterEach, describe, expect, it, vi } from "@effect/vitest"
import * as Fetch from "../src/Fetch.ts"

afterEach(() => {
  vi.unstubAllGlobals()
})

const sending = () => {
  const sent: Array<Request> = []

  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    sent.push(new Request(input, init))

    return Response.json({})
  })

  return sent
}

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const headersOf = (sent: ReadonlyArray<Request>) => sent.map(({ headers }) => Object.fromEntries(headers))

describe("Fetch.fetch", () => {
  it("rejects outside a scenario, sending nothing", async () => {
    const sent = sending()

    await expect(Fetch.fetch("https://gateway.dummy.test/v1/messages")).rejects.toThrow("outside a scenario")
    expect(sent).toEqual([])
  })

  it("adds the current scenario's headers to a request's own, over one of the same name", async () => {
    const sent = sending()
    const scenario = { "x-dummy-run": "dummy-run", "x-dummy-session": "dummy-session" }

    await Fetch.within(scenario, async () => {
      await Fetch.fetch("https://gateway.dummy.test/v1/messages", {
        method: "POST",
        headers: { "x-dummy-version": "1", "x-dummy-session": "dummy-other-session" }
      })
      await Fetch.fetch(new Request("https://gateway.dummy.test/v1/models", { headers: { "x-dummy-key": "k" } }))
    })

    expect(sent.map(({ method }) => method)).toEqual(["POST", "GET"])
    expect(headersOf(sent)).toEqual([
      { "x-dummy-version": "1", "x-dummy-run": "dummy-run", "x-dummy-session": "dummy-session" },
      { "x-dummy-key": "k", "x-dummy-run": "dummy-run", "x-dummy-session": "dummy-session" }
    ])
  })

  it("gives each of two scenarios running at once its own headers, and none after", async () => {
    const sent = sending()

    await Promise.all([
      Fetch.within({ "x-dummy-session": "first" }, () => later(20).then(() => Fetch.fetch("https://dummy.test/1"))),
      Fetch.within({ "x-dummy-session": "second" }, () => later(5).then(() => Fetch.fetch("https://dummy.test/2")))
    ])

    expect(headersOf(sent).toSorted((a, b) => String(a["x-dummy-session"]).localeCompare(String(b["x-dummy-session"]))))
      .toEqual([{ "x-dummy-session": "first" }, { "x-dummy-session": "second" }])
    await expect(Fetch.fetch("https://dummy.test/3")).rejects.toThrow("outside a scenario")
  })

  it("holds a scenario entered for the rest of the context, until it is left", async () => {
    const sent = sending()
    const leave = Fetch.enter({ "x-dummy-session": "entered" })

    await Fetch.fetch("https://dummy.test/1")
    leave()

    await expect(Fetch.fetch("https://dummy.test/2")).rejects.toThrow("outside a scenario")
    expect(headersOf(sent)).toEqual([{ "x-dummy-session": "entered" }])
  })
})

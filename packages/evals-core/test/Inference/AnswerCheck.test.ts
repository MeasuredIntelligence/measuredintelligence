import { describe, expect, it } from "@effect/vitest"
import { AnswerCheck, type Message, Settings, Tool } from "@measuredintelligence/evals-core"
import { Effect, Logger, Option, Predicate, References, type Schema } from "effect"

const REPORT: Tool.Tool = {
  name: Tool.Name.make("file_report"),
  parameters: {
    type: "object",
    properties: {
      site: {
        type: "object",
        properties: { name: { type: "string" }, turbines: { type: "number" } },
        required: ["name", "turbines"],
        additionalProperties: false
      },
      notes: { anyOf: [{ type: "string" }, { type: "null" }] }
    },
    required: ["site", "notes"],
    additionalProperties: false
  },
  strict: true
}

const LOOSE: Tool.Tool = { ...REPORT, name: Tool.Name.make("file_loose"), strict: false }

const asked = AnswerCheck.asked([REPORT, LOOSE], Option.none())

const calling = (name: string, args: string): Message.Assistant => ({
  role: "assistant",
  tool_calls: [{ id: "call_1", name: Tool.Name.make(name), arguments: args }]
})

const said = (content: string): Message.Assistant => ({ role: "assistant", content })

const strictTool = (name: string, parameters: Schema.JsonObject): Tool.Tool => ({
  name: Tool.Name.make(name),
  parameters,
  strict: true
})

const outputOf = (strict: boolean) =>
  AnswerCheck.asked(
    [REPORT],
    Option.some({
      output: Settings.Output.cases.Json.make({ schema: Settings.JsonSchema.make(REPORT.parameters ?? {}), strict })
    })
  )

const forcing = (mode: Settings.ToolMode) => AnswerCheck.asked([], Option.some({ toolChoice: { mode } }))

const report = AnswerCheck.Constraint.cases.Tool.make({ name: REPORT.name })

const output = AnswerCheck.Constraint.cases.Output.make({})

const SECRET = "dummy-customer-secret"

const nothing = (held: number): AnswerCheck.Checked => ({
  violations: [],
  unchecked: [],
  held: AnswerCheck.HeldCount.make(held)
})

const issuesOf = ({ violations }: AnswerCheck.Checked) =>
  violations.flatMap((violation) => Predicate.isTagged(violation, "OffSchema") ? [violation.issue] : [])

describe("AnswerCheck.check", () => {
  it("finds nothing in a call to a strict tool whose arguments fit its schema, which it was held to", () => {
    const fits = JSON.stringify({ site: { name: SECRET, turbines: 4 }, notes: null })

    expect(AnswerCheck.check(asked, calling(REPORT.name, fits), Option.some("tool_calls"))).toEqual(nothing(1))
  })

  it("finds an object field answered as a string, a required field missing, and an extra key, without their values", () => {
    const cases = [
      { site: SECRET, notes: null },
      { site: { name: SECRET }, notes: null },
      { site: { name: "dummy", turbines: 4 }, notes: null, extra: SECRET }
    ]

    const found = cases.map((args) =>
      AnswerCheck.check(asked, calling(REPORT.name, JSON.stringify(args)), Option.none())
    )

    expect(found.map(({ violations }) => violations.map((violation) => violation.constraint))).toEqual([
      [report],
      [report],
      [report]
    ])
    expect(found.flatMap(issuesOf)).toEqual([
      "site: Expected object",
      "site.turbines: Missing key",
      "extra: Unexpected key"
    ])
  })

  it("never repeats a value its schema holds: an enum's, or a const's", () => {
    const secretive = strictTool("dummy_secretive", {
      type: "object",
      properties: { tier: { enum: [SECRET, `${SECRET}-2`] }, code: { const: SECRET } },
      required: ["tier", "code"],
      additionalProperties: false
    })

    const checked = AnswerCheck.check(
      AnswerCheck.asked([secretive], Option.none()),
      calling(secretive.name, JSON.stringify({ tier: "dummy", code: "dummy" })),
      Option.none()
    )

    expect(checked.violations).toHaveLength(1)
    expect(issuesOf(checked).join("\n")).not.toContain(SECRET)
    expect(issuesOf(checked)).toEqual([expect.stringMatching(/^tier: .*; code: /)])
  })

  it("finds a strict tool's call whose arguments aren't JSON, without repeating them", () => {
    const { violations } = AnswerCheck.check(asked, calling(REPORT.name, `{"site": "${SECRET}`), Option.none())

    expect(violations).toEqual([AnswerCheck.Violation.cases.NotJson.make({ constraint: report })])
  })

  it("lets a call's arguments hold keys its schema leaves open, and finds them where it closes the object", () => {
    const open = strictTool("open", { type: "object", properties: { a: { type: "number" } }, required: ["a"] })
    const closed = strictTool("closed", { ...open.parameters, additionalProperties: false })
    const both = AnswerCheck.asked([open, closed], Option.none())
    const extra = JSON.stringify({ a: 1, b: 2 })

    expect(AnswerCheck.check(both, calling("open", extra), Option.some("tool_calls"))).toEqual(nothing(1))
    expect(issuesOf(AnswerCheck.check(both, calling("closed", extra), Option.some("tool_calls")))).toEqual([
      "b: Unexpected key"
    ])
  })

  it("never checks a call to a tool offered without strict, or one the request didn't offer", () => {
    for (const name of [LOOSE.name, "dummy_unoffered"]) {
      expect(AnswerCheck.check(asked, calling(name, "not json"), Option.none())).toEqual(nothing(0))
    }
  })

  it("reads a draft-07 schema's definitions, as older generators write them", () => {
    const draft07 = strictTool("dummy_draft07", {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      properties: { site: { $ref: "#/definitions/Site" } },
      required: ["site"],
      definitions: { Site: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } }
    })

    const undeclared = strictTool("dummy_undeclared", {
      type: "object",
      properties: { site: { $ref: "#/definitions/Site" } },
      required: ["site"],
      definitions: { Site: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } }
    })

    for (const tool of [draft07, undeclared]) {
      const tools = AnswerCheck.asked([tool], Option.none())

      expect(issuesOf(AnswerCheck.check(tools, calling(tool.name, JSON.stringify({ site: {} })), Option.none())))
        .toEqual([
          "site.name: Missing key"
        ])
      expect(AnswerCheck.check(tools, calling(tool.name, JSON.stringify({ site: { name: "x" } })), Option.none()))
        .toEqual(
          nothing(1)
        )
    }
  })

  it("counts a called tool whose schema Effect can't translate as unchecked, where it fails, quoting nothing of it", () => {
    const unreadable = strictTool("dummy_unreadable", {
      type: "object",
      properties: { list: { type: "array", contains: { const: SECRET } } }
    })

    const { held, unchecked, violations } = AnswerCheck.check(
      AnswerCheck.asked([unreadable], Option.none()),
      calling(unreadable.name, "{}"),
      Option.none()
    )

    expect(violations).toEqual([])
    expect(held).toBe(0)
    expect(unchecked).toEqual([{
      constraint: AnswerCheck.Constraint.cases.Tool.make({ name: unreadable.name }),
      reason: "can't be translated at #/properties/list/contains"
    }])
  })

  it("translates only the schemas of the tools an answer calls", () => {
    const unreadable = strictTool("dummy_unreadable", { type: "object", unevaluatedProperties: false })

    expect(
      AnswerCheck.check(
        AnswerCheck.asked([REPORT, unreadable], Option.none()),
        calling(REPORT.name, JSON.stringify({ site: { name: "x", turbines: 1 }, notes: null })),
        Option.none()
      )
    ).toEqual(nothing(1))
  })

  it("ignores a schema's patterns, which come from an untrusted schema", () => {
    const patterned = strictTool("dummy_patterned", {
      type: "object",
      properties: { code: { type: "string", pattern: "^(a+)+$" } },
      required: ["code"],
      additionalProperties: false
    })

    expect(
      AnswerCheck.check(
        AnswerCheck.asked([patterned], Option.none()),
        calling(patterned.name, "{\"code\":\"b\"}"),
        Option.none()
      )
    ).toEqual(nothing(1))
  })
})

describe("AnswerCheck.check of an output", () => {
  const fits = JSON.stringify({ site: { name: "dummy", turbines: 4 }, notes: "dummy" })

  it("holds content to a strict JSON output's schema, and leaves a non-strict one alone", () => {
    expect(AnswerCheck.check(outputOf(true), said(fits), Option.some("stop"))).toEqual(nothing(1))
    expect(AnswerCheck.check(outputOf(true), said(SECRET), Option.some("stop")).violations).toEqual([
      AnswerCheck.Violation.cases.NotJson.make({ constraint: output })
    ])
    expect(
      AnswerCheck.check(outputOf(true), said(JSON.stringify({ site: SECRET, notes: null })), Option.some("stop"))
        .violations
    )
      .toEqual([
        AnswerCheck.Violation.cases.OffSchema.make({
          constraint: output,
          issue: AnswerCheck.Issue.make("site: Expected object")
        })
      ])
    expect(AnswerCheck.check(outputOf(false), said(SECRET), Option.some("stop"))).toEqual(nothing(0))
  })

  it("doesn't hold an answer that calls a tool to its output, the text it says before the call included", () => {
    const preamble: Message.Assistant = {
      ...calling(REPORT.name, fits.replace("dummy", "x")),
      content: "Let me file it."
    }

    expect(AnswerCheck.check(outputOf(true), preamble, Option.some("tool_calls"))).toEqual(nothing(1))
    expect(AnswerCheck.check(outputOf(true), said("Let me file it."), Option.some("tool_calls"))).toEqual(nothing(0))
  })

  it("holds content to a json_object output: JSON, and an object", () => {
    const jsonObject = AnswerCheck.asked([], Option.some({ output: Settings.Output.cases.JsonObject.make({}) }))

    expect(AnswerCheck.check(jsonObject, said("{\"any\":1}"), Option.some("stop"))).toEqual(nothing(1))
    expect(AnswerCheck.check(jsonObject, said(SECRET), Option.some("stop")).violations).toEqual([
      AnswerCheck.Violation.cases.NotJson.make({ constraint: output })
    ])
    expect(issuesOf(AnswerCheck.check(jsonObject, said("[1]"), Option.some("stop")))).toEqual(["Expected object"])
  })
})

describe("AnswerCheck.check of a forced tool choice", () => {
  const named = Settings.ToolMode.cases.Tool.make({ name: REPORT.name })
  const required = Settings.ToolMode.cases.Required.make({})

  it("finds an answer without the call its tool choice forced", () => {
    expect(AnswerCheck.check(forcing(named), said("dummy"), Option.some("stop")).violations).toEqual([
      AnswerCheck.Violation.cases.NotCalled.make({
        constraint: AnswerCheck.Constraint.cases.ToolChoice.make({ name: REPORT.name })
      })
    ])
    expect(AnswerCheck.check(forcing(named), calling("dummy_other", "{}"), Option.some("tool_calls")).violations)
      .toHaveLength(1)
    expect(AnswerCheck.check(forcing(required), said("dummy"), Option.some("stop")).violations).toEqual([
      AnswerCheck.Violation.cases.NotCalled.make({ constraint: AnswerCheck.Constraint.cases.ToolChoice.make({}) })
    ])
  })

  it("finds nothing in an answer that makes the call, and holds no answer to a choice that forces none", () => {
    expect(AnswerCheck.check(forcing(named), calling(REPORT.name, "{}"), Option.some("tool_calls"))).toEqual(nothing(1))
    expect(AnswerCheck.check(forcing(required), calling("dummy_other", "{}"), Option.some("tool_calls"))).toEqual(
      nothing(1)
    )
    expect(AnswerCheck.check(forcing(Settings.ToolMode.cases.Auto.make({})), said("dummy"), Option.some("stop")))
      .toEqual(
        nothing(0)
      )
  })
})

describe("AnswerCheck.log", () => {
  it.effect("logs the kinds of an answer's violations at Warn and of its unchecked constraints at Info, with who answered what, and never a tool's name or a path", () =>
    Effect.gen(function*() {
      const logged: Array<{ level: string; message: unknown; annotations: string }> = []

      const logger = Logger.make<unknown, void>(({ fiber, logLevel, message }) => {
        logged.push({
          level: logLevel,
          message,
          annotations: JSON.stringify(fiber.getRef(References.CurrentLogAnnotations))
        })
      })

      const issue = AnswerCheck.Issue.make("dummy issue")

      yield* AnswerCheck.log(
        {
          violations: [
            AnswerCheck.Violation.cases.NotJson.make({ constraint: report }),
            AnswerCheck.Violation.cases.OffSchema.make({ constraint: report, issue })
          ],
          unchecked: [{ constraint: report, reason: issue }],
          held: AnswerCheck.HeldCount.make(2)
        },
        { upstream: "dummy-upstream", model: "dummy/model" }
      ).pipe(Effect.provide(Logger.layer([logger])))

      expect(logged.map(({ level, message }) => [level, message])).toEqual([
        ["Warn", [expect.any(String), {
          violations: [{ kind: "NotJson", constraint: "Tool" }, { kind: "OffSchema", constraint: "Tool" }],
          held: 2
        }]],
        ["Info", [expect.any(String), { unchecked: ["Tool"], held: 2 }]]
      ])
      expect(JSON.stringify(logged)).not.toContain(report.name)
      expect(JSON.stringify(logged)).not.toContain(issue)
      expect(logged.map(({ annotations }) => JSON.parse(annotations))).toEqual(
        logged.map(() => ({ upstream: "dummy-upstream", model: "dummy/model" }))
      )
    }))
})

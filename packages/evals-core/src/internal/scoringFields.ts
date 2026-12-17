import { Effect, Record, Schema } from "effect"
import type { TasksetHelpers } from "../Scoring/ReplayConfig.ts"
import * as Described from "./described.ts"
import * as Tool from "./verifiersTool.ts"

export const called = {
  any: { turns: "turns that call any tool", calls: "calls a tool" },
  none: { turns: "turns that call no tool, answering in text or with nothing", calls: "calls no tool" }
}

const TOOLS_EXPECTED = "[name, …]"

export const toolsMatching = (which: string, names: string, all: string) =>
  Schema.NullOr(Schema.Union([
    Schema.Literals(Record.keys(called)),
    Schema.NonEmptyArray(Tool.Name).check(Schema.isUnique())
  ])).annotateKey({
    description: `${which}:\n` + Described.values([
      ...Described.literals(Record.map(called, ({ turns }) => turns)),
      [TOOLS_EXPECTED, `turns that call any of these tools, by name: ${names}`]
    ]) + `\nDefault null: ${all}.`
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))

const toolsShownMeans = {
  none: "no definitions: it sees each tool call and its result only",
  called: "the tools whose calls or results it is shown, in the session or the replies it judges",
  all: "every tool the assistant was offered, called or not"
}

const ToolsShownSet = Schema.Literals(Record.keys(toolsShownMeans)).annotate({
  identifier: "ToolsShown",
  description: Described.values(Described.literals(toolsShownMeans))
})

export type ToolsShown = typeof ToolsShownSet.Type

export const toolsShownField = ToolsShownSet.annotateKey({
  description: Described.oneOf(
    "Which tools' definitions (name, description and parameters) it is shown, each cut at maxChars. Default " +
      "\"called\". One of:",
    ToolsShownSet
  )
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed<ToolsShown>("called")))

export const maxCharsField = Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotateKey({
  description:
    "How many characters of each message it shows before cutting the rest; the system messages a session opens " +
    "with are always whole. Default 8000; null shows every message whole."
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed(8000)))

export const askTwiceField = Schema.Boolean.annotateKey({
  description: "Asks the judge each question twice, and a third time where the two answers differ, then records " +
    "the answer most calls gave, or the middle one where all three differ. Use it while testing a judge to find what " +
    "it can't decide (`runs verdicts --disagreed` lists the verdicts whose calls differed), fix it, then turn it off. " +
    "Default false."
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false)))

export const TURNS =
  "Which points it judges: `tools`, the tools called at each point on the side `on` names, the recorded turn or " +
  "the subject's reply, and `final`, whether the point is at the trace's last assistant turn. Default {}: every point."

export type SubjectKind = "production" | "candidate"

export const scorersFor = (subject: SubjectKind, helpers: TasksetHelpers): TasksetHelpers =>
  subject === "production" ? { ...helpers, fromBaseline: { rewards: {}, metrics: {}, judges: {} } } : helpers

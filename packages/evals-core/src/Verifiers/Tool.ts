/**
 * Verifiers' `_tools_hash` (`verifiers/v1/graph.py:318-321`).
 *
 * Ported from verifiers (MIT, Copyright (c) 2026 Prime Intellect).
 */
import { ToolsHash } from "../Ids.ts"
import * as Digest from "../internal/digest.ts"
import * as PythonJson from "../internal/pythonJson.ts"
import type { Tool } from "../internal/verifiersTool.ts"

export * from "../internal/verifiersTool.ts"

export const hash = (tools: ReadonlyArray<Tool>): ToolsHash => {
  const payload = tools.map((tool) => ({
    type: "function",
    description: "",
    parameters: {},
    ...Object.fromEntries(Object.entries(tool).filter(([, value]) => value !== null && value !== undefined))
  }))

  return ToolsHash.make(Digest.ofText(PythonJson.dumps(PythonJson.fromJson(payload), PythonJson.COMPACT_SEPARATORS)))
}

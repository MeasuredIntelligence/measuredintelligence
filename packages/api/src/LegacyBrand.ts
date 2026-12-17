import { Option } from "effect"
import { Headers } from "effect/http"
import * as EvalHeader from "./Route/EvalHeader.ts"

interface Name {
  readonly current: string
  readonly legacy: string
}

export const sentinelModel = {
  current: "measured/auto",
  legacy: "ambral/auto"
} as const

export const sentinelOwner = {
  current: "measured",
  legacy: "ambral"
} as const

export const headers = {
  cliVersion: { current: "measured-cli-version", legacy: "ambral-cli-version" },
  cliMinimum: { current: "measured-cli-minimum", legacy: "ambral-cli-minimum" },
  eval: { current: EvalHeader.NAME, legacy: "x-ambral-eval" },
  upstream: { current: "x-measured-upstream", legacy: "x-ambral-upstream" },
  labels: { current: "x-measured-labels", legacy: "x-ambral-labels" },
  endUser: { current: "x-measured-end-user", legacy: "x-ambral-end-user" },
  route: { current: "x-measured-route", legacy: "x-ambral-route" },
  model: { current: "x-measured-model", legacy: "x-ambral-model" },
  workload: { current: "x-measured-workload", legacy: "x-ambral-workload" },
  recording: { current: "x-measured-recording", legacy: "x-ambral-recording" }
} as const

export const matches = (value: string, name: Name): boolean => value === name.current || value === name.legacy

export const names = (name: Name): readonly [string, string] => [name.current, name.legacy]

export const readHeader = (found: Headers.Headers, header: Name): Option.Option<string> =>
  Option.orElse(Headers.get(found, header.current), () => Headers.get(found, header.legacy))

export const hasHeader = (found: Headers.Headers, header: Name): boolean =>
  Headers.has(found, header.current) || Headers.has(found, header.legacy)

export const legacyAlias = (header: Name) => ({
  description: `Legacy alias for \`${header.current}\`.`
})

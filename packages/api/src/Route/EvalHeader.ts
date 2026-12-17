import { Schema, SchemaTransformation } from "effect"
import { ModelId, RunId, WorkloadName } from "../internal/reportIds.ts"

export const NAME = "x-measured-eval"

export const EvalHeader = Schema.Struct({ run: RunId, workload: WorkloadName, model: ModelId }).annotate({
  identifier: "EvalHeader"
})

export type EvalHeader = typeof EvalHeader.Type

const FORM = /^([^;\s]+)\s*;\s*workload=([^;\s]+)\s*;\s*model=(.+)$/s

export const Header = Schema.String.check(Schema.isPattern(FORM)).annotate({
  description:
    "`<run>; workload=<workload>; model=<model>`: the request is a call of an eval run, which Measured Intelligence's SDKs " +
    "set. A request that names no workload (no `x-workload`, no model suffix) is for the run's. A request for the " +
    "run's workload is served the run's model, one of the workload's pool, and a request for another workload that " +
    "workload's primary. Either way it is recorded as an eval trace of the run, never as " +
    "production. It needs a session, and a value that doesn't parse is a 400."
}).pipe(
  Schema.decodeTo(
    EvalHeader,
    SchemaTransformation.transform<{ readonly run: string; readonly workload: string; readonly model: string }, string>(
      {
        decode: (text) => {
          const [, run = "", workload = "", model = ""] = FORM.exec(text) ?? []

          return { run, workload, model }
        },
        encode: ({ run, workload, model }) => `${run}; workload=${workload}; model=${model}`
      }
    )
  )
)

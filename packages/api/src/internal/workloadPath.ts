import { Ids } from "@measuredintelligence/evals-core/schemas"
import { Schema, SchemaTransformation } from "effect"

export const ResourceName = Schema.String.check(Schema.isPattern(Ids.NAME_PATTERN))

export const WorkloadPath = Schema.String.check(Schema.isPattern(/^[^/]+\/[^/]+$/)).pipe(
  Schema.decodeTo(
    Schema.Struct({ workload: Schema.String, name: Schema.String }),
    SchemaTransformation.transform({
      decode: (text) => {
        const [workload = "", name = ""] = text.split("/")

        return { workload, name }
      },
      encode: ({ workload, name }) => `${workload}/${name}`
    })
  )
)

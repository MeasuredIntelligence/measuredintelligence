import { Schema } from "effect"
import { OrgId, WorkloadName } from "../../Ids.ts"

export const InOrg = Schema.Struct({ org: OrgId })

export type InOrg = typeof InOrg.Type

export const OfWorkload = { ...InOrg.fields, workload: WorkloadName }

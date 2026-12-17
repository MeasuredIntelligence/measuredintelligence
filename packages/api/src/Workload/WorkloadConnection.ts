import { Schema, Struct } from "effect"
import * as LegacyBrand from "../LegacyBrand.ts"
import * as Sessions from "../Trace/Sessions.ts"
import { Workload } from "./Workload.ts"

const Header = Schema.Struct({
  name: Schema.String,
  value: Schema.optional(Schema.String),
  description: Schema.String
}).annotate({ identifier: "ConnectionHeader" })

export const Connection = Schema.Struct({
  baseUrl: Schema.String,
  messagesBaseUrl: Schema.String,
  model: Schema.Literal(LegacyBrand.sentinelModel.current),
  headers: Schema.Array(Header)
}).annotate({ identifier: "WorkloadConnection" })

export type Connection = typeof Connection.Type

export const Endpoint = Connection.mapFields(Struct.pick(["baseUrl", "messagesBaseUrl"])).annotate({
  identifier: "WorkloadEndpoint"
})

export type Endpoint = typeof Endpoint.Type

export const Details = Schema.Struct({
  workload: Workload,
  connection: Connection,
  production: Schema.optional(Sessions.Production).annotateKey({
    description: "Its production traffic over the `range` asked for. Absent when none was."
  })
}).annotate({ identifier: "WorkloadDetails" })

export type Details = typeof Details.Type

export const endpointOf = (gateway: string): Endpoint => ({
  baseUrl: new URL("/v1", gateway).href,
  messagesBaseUrl: new URL(gateway).origin
})

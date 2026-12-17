import { Schema } from "effect"
import { TasksetId } from "../Ids.ts"
import * as Paging from "../Paging.ts"
import * as Run from "./Run.ts"
import * as Taskset from "./Taskset.ts"

export const Listed = Schema.Struct({
  taskset: Taskset.Taskset,
  last: Schema.optional(Run.Summary).annotateKey({
    description: "Its newest run not marked `local`, as `GET /runs` lists it (a run whose suite said nothing is " +
      "kept). Absent until it has one."
  }),
  local: Paging.Total.annotate({
    description: "How many of its runs are marked `local`, which `last` leaves out: `GET /runs?source=local` lists " +
      "them"
  })
}).annotate({ identifier: "TasksetListed" })

export type Listed = typeof Listed.Type

export const Page = Paging.page("TasksetPage", Listed, TasksetId)

export type Page = typeof Page.Type

export const Query = Schema.Struct({ sort: Schema.optional(Taskset.Sort) }).annotate({ identifier: "TasksetQuery" })

export type Query = typeof Query.Type

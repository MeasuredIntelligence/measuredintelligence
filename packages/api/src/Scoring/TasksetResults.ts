import { Score, Time } from "@measuredintelligence/evals-core/schemas"
import { Schema, Struct } from "effect"
import * as Pricing from "../Billing/Pricing.ts"
import { RunId, ScorerName, TaskKey, TasksetAddress } from "../Ids.ts"
import * as Labels from "../Label/Labels.ts"
import * as Paging from "../Paging.ts"
import * as OfflineResult from "./OfflineResult.ts"
import * as OfflineRun from "./OfflineRun.ts"
import * as Run from "./Run.ts"
import * as Taskset from "./Taskset.ts"
import * as Trials from "./Trials.ts"

const Tally = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const MAX_RUNS = 12

export const MAX_MODELS = 6

export const By = Schema.Literals(["run", "model"]).annotate({ identifier: "TasksetResultsBy" })

export type By = typeof By.Type

export const Source = Schema.Literals(["not-local", "ci", "local", "all"]).annotate({
  identifier: "TasksetResultsSource",
  description: "Which runs to read by where their suite ran: `not-local` (the default) every run but those marked " +
    "`local`, so a run that said nothing is kept; `ci` or `local` only those marked so; `all` every run"
})

export type Source = typeof Source.Type

export const Only = Schema.Literals(["differ", "mixed", "failing", "added", "changed", "fell"]).annotate({
  identifier: "TasksetResultsOnly",
  description: "Only rows that hold, by its suite's verdict on each repeat (1 passed, 0 failed), or its score " +
    "where it gave none. Two columns compare only where both ran the same revision of the task the same number of " +
    "times. `differ`, two columns that compare passed different counts of repeats (or, without verdicts, scored " +
    "different means); `mixed`, some column passed some of its repeats and failed others (or scored them " +
    "differently); `failing`, some repeat failed (or scored below 1); and by run only: `added`, some column ran it " +
    "and the column before didn't; `changed`, some column ran another revision of its task than the column before; " +
    "`fell`, some column passed fewer repeats than the column before, which it compares with (or, without " +
    "verdicts, scored a lower mean)"
})

export type Only = typeof Only.Type

export const Sort = Schema.Literals(["passes", "id"]).annotate({
  identifier: "TasksetResultsSort",
  description: "The rows' order: `passes` (the default), the lowest share first: over every repeat of the row in " +
    "the columns shown, each 1 or 0 by its suite's verdict, or its score where it gave none, their mean; a row with " +
    "neither last; `id`, by id"
})

export type Sort = typeof Sort.Type

const Depth = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))

export const Query = Schema.Struct({
  by: By,
  runs: Schema.optional(
    Schema.ArrayEnsure(RunId).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_RUNS))
  ).annotateKey({
    description: "By run: these runs, oldest first, in place of counting back (`last`). Each is shown on `model`, or " +
      "on its first subject when no `model` is given."
  }),
  last: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_RUNS }))).annotateKey({
    description: "By run: how many of the newest runs the filters admit on `model` to show, oldest first. 12, the " +
      "most, when neither it nor `runs` is given."
  }),
  model: Schema.optional(Trials.Named).annotateKey({
    description: "By run: the model whose runs to show (a run asked under a prompt is shown on its model), or " +
      "`production`. The first subject of the newest run the filters admit when not given."
  }),
  models: Schema.optional(
    Schema.ArrayEnsure(Trials.Named).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_MODELS))
  ).annotateKey({ description: "By model: only these models' runs. Every model's, the cheapest 6, when not given." }),
  label: Schema.optional(Labels.Filters).annotateKey({
    description: "Only runs labelled so: `k=v`, or `k` with any value. Repeated, each must hold."
  }),
  since: Schema.optional(Time.EpochMillis).annotateKey({ description: "Only runs started at or after it." }),
  source: Schema.optional(Source),
  scenario: Schema.optional(OfflineRun.ScenarioPrefix).annotateKey({
    description: "An offline taskset's: only scenarios whose id starts so."
  }),
  check: Schema.optional(ScorerName).annotateKey({
    description: "Only that check's: each cell's score is its mean, of the repeats it scored, and only the tasks " +
      "it scored are rows."
  }),
  depth: Schema.optional(Depth).annotateKey({
    description: "An offline taskset's: one row for each start of the scenarios' ids this many segments long, each " +
      "id split after a `/` and after a ` > `, its cells adding up the scenarios under it (`refunds/` holds " +
      "`refunds/over-the-limit`). `only` keeps scenarios before they are added up."
  }),
  only: Schema.optional(Only),
  sort: Schema.optional(Sort)
}).annotate({ identifier: "TasksetResultsQuery" })

export type Query = typeof Query.Type

const Filters = Query.mapFields(Struct.assign({
  source: Query.fields.source.annotateKey({
    description: "Which runs were read by where their suite ran, `not-local` when not asked. Absent with `runs`, " +
      "which names them."
  }),
  sort: Sort,
  model: Query.fields.model.annotateKey({
    description: "By run: the model shown, as asked or as chosen. Absent when no run was admitted."
  }),
  last: Query.fields.last.annotateKey({ description: "By run: how many runs were counted back. Absent with `runs`." })
})).annotate({ identifier: "TasksetResultsFilters" })

export type Filters = typeof Filters.Type

export const Common = Schema.Struct({ trials: Tally, passed: Tally, failed: Tally }).annotate({
  identifier: "TasksetResultsCommon",
  description: "Of the column's repeats, those of the tasks every column ran at one revision: how many, and how " +
    "many passed and failed by its suite's verdict"
})

const Column = Schema.Struct({
  run: RunId,
  subject: Trials.Subject,
  ...Struct.pick(Run.Run.fields, ["status", "source", "labels", "createdAt"]),
  progress: OfflineResult.Progress.annotate({
    description: "How many tasks and repeats it ran, and how many passed and failed by its suite's verdict. Of a " +
      "replay run, only the trials that didn't fail: `runs show` lists those."
  }),
  moved: Schema.optional(Schema.Struct({ added: Tally, removed: Tally })).annotateKey({
    description: "By run, from the second column: how many tasks it ran that the column before didn't (`added`), " +
      "and how many that column ran that it didn't (`removed`)"
  }),
  episodes: Schema.optional(Score.Summary).annotateKey({
    description: "Its tasks' scores, each repeat's weighted mean of its rewards. Absent when none has one."
  }),
  checks: Schema.Array(Score.ScorerScores).annotateKey({
    description: "Each check's scores over its repeats, by name: an offline run's rewards, a replay run's scorers " +
      "over each reply"
  }),
  common: Common,
  costPerScenario: Schema.optional(Pricing.Usd).annotateKey({
    description: "An offline run's: what the sessions of its results cost, in USD, under the run's workload, over " +
      "how many scenarios it ran. Only the sessions a result names count, so a session the suite never reported " +
      "doesn't, unlike the run's `cost` in `runs show`, which counts every session of its workload. A session's cost " +
      "reaches Measured Intelligence about 30 seconds after its last call. Absent for a replay run."
  })
}).annotate({ identifier: "TasksetResultsColumn" })

export type Column = typeof Column.Type

const TaskField = Schema.String.pipe(Schema.brand("TasksetTaskField")).annotate({ identifier: "TasksetTaskField" })

const Mark = Schema.Literals(["added", "changed", "removed"]).annotate({ identifier: "TasksetResultsMark" })

const Cell = Schema.Struct({
  runs: Tally.annotateKey({ description: "Its repeats: 0 when the column didn't run the row" }),
  passed: Tally.annotateKey({ description: "Of its repeats, those its suite said passed" }),
  failed: Tally.annotateKey({
    description: "Of its repeats, those its suite said failed. With `passed`, 0 when it gave no verdict"
  }),
  score: Schema.optional(Score.Score).annotateKey({
    description: "Its repeats' mean score (with `check`, the check's). Absent when none has one."
  }),
  revision: Schema.optional(TaskKey).annotateKey({
    description: "The revision of the task it ran, its last repeat's. Absent for a row of several scenarios."
  }),
  mark: Schema.optional(Mark).annotateKey({
    description: "By run: `added`, it ran the row and the column before didn't; `removed`, the column before ran it " +
      "and it didn't; and in either read, `changed`, it ran another revision of the task than the column before, " +
      "so the two don't compare. Absent otherwise, and for a row of several scenarios."
  }),
  changed: Schema.optional(Schema.Array(TaskField)).annotateKey({
    description: "With `changed`, of an offline taskset: the task's top-level keys whose content differs from the " +
      "revision the column before ran"
  })
}).annotate({ identifier: "TasksetResultsCell" })

export type Cell = typeof Cell.Type

export const ResultRow = Schema.Struct({
  task: Taskset.TaskCursor.annotateKey({
    description: "An offline taskset's scenario, by id, or with `depth` the start of the ids it adds up; a replay " +
      "taskset's branch, `tr_…:<node>`"
  }),
  scenarios: Schema.optional(Tally).annotateKey({ description: "With `depth`: how many scenarios it adds up." }),
  cells: Schema.Array(Cell)
}).annotate({ identifier: "TasksetResultsRow" })

export const Rows = Paging.page("TasksetResultsRowPage", ResultRow, Taskset.TaskCursor)

export const Results = Schema.Struct({
  taskset: TasksetAddress,
  kind: Taskset.Kind,
  filters: Filters,
  columns: Schema.Array(Column),
  common: Tally.annotateKey({ description: "How many tasks every column ran, each at one revision" }),
  rows: Rows,
  left: Schema.Struct({
    columns: Tally.annotateKey({
      description: "By run, the runs the filters admit past the newest `last`; by model, the models past the " +
        "cheapest 6"
    }),
    local: Tally.annotateKey({
      description: "With `source` `not-local`, the runs the other filters admit that were left out for being marked " +
        "`local`: `source=all` reads them too"
    })
  }).annotate({ identifier: "TasksetResultsLeft", description: "What the read left out, by count" })
}).annotate({ identifier: "TasksetResults" })

export type Results = typeof Results.Type

export const scoped = {
  run: ["runs", "last", "model"],
  model: ["models"],
  offline: ["scenario", "depth"]
} as const

export const picking = ["label", "since", "source"] as const

const FilterName = Schema.Literals([...scoped.run, ...scoped.model, ...scoped.offline, ...picking, "only"]).annotate({
  identifier: "TasksetResultsFilterName"
})

export type FilterName = typeof FilterName.Type

export class FilterNotApplicable extends Schema.TaggedError<FilterNotApplicable>()(
  "TasksetResultsFilterNotApplicable",
  { filter: FilterName, by: By, kind: Taskset.Kind },
  { httpApiStatus: 400 }
) {}

export class TooLarge extends Schema.TaggedError<TooLarge>()("TasksetResultsTooLarge", {
  taskset: TasksetAddress,
  limit: Tally,
  by: By,
  kind: Taskset.Kind
}, { httpApiStatus: 400 }) {}

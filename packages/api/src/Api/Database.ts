import { HttpApiMiddleware } from "effect/http-api"
import type { SqlClient } from "effect/sql"
import { Unavailable } from "../Errors.ts"

export class Connection extends HttpApiMiddleware.Service<Connection, {
  provides: SqlClient.SqlClient
}>()(
  "@measuredintelligence/api/Api/Database/Connection",
  { error: Unavailable }
) {}

import { V1Migration } from "@opencode/core/database/v1-migration"
import { HttpApiBuilder } from "effect/http-api"
import { Effect } from "effect"
import { Api } from "../api"

export const MigrationHandler = HttpApiBuilder.group(Api, "server.migration", (handlers) =>
  handlers.handle(
    "migration.v1.status",
    Effect.fnUntraced(function* () {
      const status = yield* V1Migration.status()
      if (status.status === "error")
        return { status: "error" as const, error: "V1 migration failed. Check server logs for details." }
      return status
    }),
  ),
)

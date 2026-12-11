import { Database } from "bun:sqlite"
import { expect } from "bun:test"
import path from "node:path"
import { Effect, Schedule } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const authorization = `Basic ${btoa("opencode:secret")}`

it.live("redacts internal migration errors and enforces auth on migration.v1.status", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-migration-route-")))
    const brokenDb = path.join(root.path, "broken.db")
    const config = path.join(root.path, "config")

    // Initialize the V2 schema first so Drizzle migrations are already recorded.
    yield* Effect.scoped(
      ServerFetch.make({
        app: { version: "test-version" },
        password: "secret",
        database: { path: brokenDb },
        config: { project: false, directory: config },
        models: { fetch: false },
        fs: { filewatcher: false },
      }),
    )

    // Add a malformed legacy `session` table so V1Migration detects legacy data and fails with a raw SQLite error.
    const sqlite = new Database(brokenDb)
    sqlite.run("CREATE TABLE session (id text PRIMARY KEY)")
    sqlite.close()

    yield* Effect.scoped(
      Effect.gen(function* () {
        const handler = yield* ServerFetch.make({
          app: { version: "test-version" },
          password: "secret",
          database: { path: brokenDb },
          config: { project: false, directory: config },
          models: { fetch: false },
          fs: { filewatcher: false },
        })

        const unauthorized = yield* Effect.promise(() =>
          handler(new Request("http://opencode.local/api/experimental/migration/v1")),
        )
        expect(unauthorized.status).toBe(401)

        const failed = yield* Effect.promise(() =>
          handler(
            new Request("http://opencode.local/api/experimental/migration/v1", {
              headers: { authorization },
            }),
          ).then((response) => response.json() as Promise<{ status: string; error?: string }>),
        ).pipe(
          Effect.filterOrFail((body) => body.status === "error"),
          Effect.retry(Schedule.spaced("10 millis")),
        )

        expect(failed).toEqual({
          status: "error",
          error: "V1 migration failed. Check server logs for details.",
        })
      }),
    )

    // Boot a clean DB afterwards so V1Migration's module-level runtimeState resets to idle for other test files.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const handler = yield* ServerFetch.make({
          app: { version: "test-version" },
          password: "secret",
          database: { path: ":memory:" },
          config: { project: false, directory: config },
          models: { fetch: false },
          fs: { filewatcher: false },
        })

        const completed = yield* Effect.promise(() =>
          handler(
            new Request("http://opencode.local/api/experimental/migration/v1", {
              headers: { authorization },
            }),
          ).then((response) => response.json() as Promise<{ status: string }>),
        )
        expect(completed).toEqual({ status: "completed" })
      }),
    )
  }),
)

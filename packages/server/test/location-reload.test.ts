import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Global } from "@opencode/util/global"
import { Effect } from "effect"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

it.live("location.reload returns a safe 503 message without leaking internal causes or paths", () =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped("opencode-location-reload-")
    const target = path.join(dir.path, "secret-internal-workspace-dir")
    yield* Effect.promise(() => fs.mkdir(target))

    const server = yield* serveRoutes(
      {
        app: { version: "test" },
        database: { path: ":memory:" },
        models: { fetch: false },
        fs: { filewatcher: false },
      },
      [Global.node.replace(tempGlobalLayer)],
    )

    const loaded = yield* Effect.promise(() =>
      server.fetch(`http://opencode.local/api/location?${new URLSearchParams({ "location[directory]": target })}`),
    )
    expect(loaded.status).toBe(200)

    // Removing the cached location directory causes rebuild during reload to fail with an internal path and stack trace.
    yield* Effect.promise(() => fs.rm(target, { recursive: true }))

    const reload = yield* Effect.promise(() =>
      server.fetch("http://opencode.local/api/location/reload", { method: "POST" }),
    )
    expect(reload.status).toBe(503)
    const body = yield* Effect.promise(() => reload.json())
    expect(body).toEqual({
      _tag: "ServiceUnavailableError",
      service: "location",
      message: "Failed to reload locations. Check server logs for details.",
    })
    expect(JSON.stringify(body)).not.toContain("secret-internal-workspace-dir")
    expect(JSON.stringify(body)).not.toContain("DirectoryNotFoundError")
  }),
)

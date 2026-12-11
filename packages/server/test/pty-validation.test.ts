import { expect } from "bun:test"
import { Effect } from "effect"
import path from "node:path"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

const authorization = `Basic ${btoa("opencode:secret")}`
const posix = process.platform === "win32" ? it.live.skip : it.live

const start = Effect.fnUntraced(function* () {
  const directory = (yield* tmpdirScoped("opencode-pty-validation-")).path
  const server = yield* serveRoutes({
    password: "secret",
    database: { path: ":memory:" },
    models: { fetch: false },
    config: { directory: path.join(directory, "config"), project: false, content: "{}" },
    fs: { filewatcher: false },
  })
  return { directory, server }
})

it.live("persistentPty.create rejects terminal dimensions above 65535 with 400 InvalidRequestError", () =>
  Effect.gen(function* () {
    const { directory, server } = yield* start()
    for (const size of [
      { cols: 65536, rows: 24 },
      { cols: 80, rows: 65536 },
    ]) {
      const response = yield* Effect.promise(() =>
        server.fetch("http://opencode.local/api/experimental/session/ses_validation/terminal", {
          method: "POST",
          headers: { authorization, "content-type": "application/json" },
          body: JSON.stringify({
            args: [],
            cwd: directory,
            title: "too-big",
            env: {},
            size,
          }),
        }),
      )
      expect(response.status).toBe(400)
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        _tag: "InvalidRequestError",
        kind: "invalid_size",
        field: "size",
      })
    }
  }),
)

it.live("persistentPty.connect rejects non-WebSocket GET requests and malformed cursor params with 400", () =>
  Effect.gen(function* () {
    const { server } = yield* start()
    const nonUpgrade = yield* Effect.promise(() =>
      server.fetch("http://opencode.local/api/experimental/persistent-pty/pty_persistent_1/connect", {
        headers: { authorization },
      }),
    )
    expect(nonUpgrade.status).toBe(400)

    for (const query of [
      "cursor=%20",
      "cursor=0x10",
      "cursor=1e2",
      "cursor=-1",
      "cursor=9007199254740992",
      "cursor=1&cursor=2",
    ]) {
      const response = yield* Effect.promise(() =>
        server.fetch(`http://opencode.local/api/experimental/persistent-pty/pty_persistent_1/connect?${query}`, {
          headers: { authorization },
        }),
      )
      expect(response.status).toBe(400)
    }
  }),
)

posix("pty.connect rejects non-WebSocket GET requests with 400 instead of 500", () =>
  Effect.gen(function* () {
    const { directory, server } = yield* start()
    const createUrl = new URL("http://opencode.local/api/pty")
    createUrl.searchParams.set("location[directory]", directory)
    const created = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const response = await server.fetch(createUrl, {
          method: "POST",
          headers: { authorization, "content-type": "application/json" },
          body: JSON.stringify({ command: "/bin/sh", args: ["-c", "sleep 30"], cwd: directory }),
        })
        expect(response.status).toBe(200)
        return (await response.json()) as { data: { id: string } }
      }),
      (terminal) =>
        Effect.promise(async () => {
          const removeUrl = new URL(`http://opencode.local/api/pty/${terminal.data.id}`)
          removeUrl.searchParams.set("location[directory]", directory)
          await server.fetch(removeUrl, { method: "DELETE", headers: { authorization } })
        }),
    )

    const connectUrl = new URL(`http://opencode.local/api/pty/${created.data.id}/connect`)
    connectUrl.searchParams.set("location[directory]", directory)
    const nonUpgrade = yield* Effect.promise(() => server.fetch(connectUrl, { headers: { authorization } }))
    expect(nonUpgrade.status).toBe(400)

    const tokenUrl = new URL(`http://opencode.local/api/pty/${created.data.id}/connect-token`)
    tokenUrl.searchParams.set("location[directory]", directory)
    const tokenRes = yield* Effect.promise(() =>
      server.fetch(tokenUrl, { method: "POST", headers: { authorization, "x-opencode-ticket": "1" } }),
    )
    expect(tokenRes.status).toBe(200)
    const { data: token } = (yield* Effect.promise(() => tokenRes.json())) as { data: { ticket: string } }

    const ticketedUrl = new URL(`http://opencode.local/api/pty/${created.data.id}/connect`)
    ticketedUrl.searchParams.set("location[directory]", directory)
    ticketedUrl.searchParams.set("ticket", token.ticket)
    const ticketedNonUpgrade = yield* Effect.promise(() => server.fetch(ticketedUrl))
    expect(ticketedNonUpgrade.status).toBe(400)
  }),
)

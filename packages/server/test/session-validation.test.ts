import { expect } from "bun:test"
import { InvalidRequestError } from "@opencode/protocol/errors"
import { Effect, Schema } from "effect"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const makeClient = Effect.fn(function* () {
  const handler = yield* ServerFetch.make({
    app: { version: "test" },
    database: { path: ":memory:" },
    fs: { filewatcher: false },
    models: { fetch: false },
  })
  return (path: string) =>
    Effect.promise(async () => {
      const response = await handler(new Request(`http://opencode.local${path}`, { method: "GET" }))
      return { status: response.status, body: await response.json() }
    })
})

it.live("rejects session.list limit above maximum and allows limit at maximum", () =>
  Effect.gen(function* () {
    const get = yield* makeClient()

    const rejected = yield* get("/api/session?limit=201")
    expect(rejected.status).toBe(400)
    const err = Schema.decodeUnknownSync(InvalidRequestError)(rejected.body)
    expect(err.field).toBe("limit")

    const allowed = yield* get("/api/session?limit=200")
    expect(allowed.status).toBe(200)
  }).pipe(Effect.scoped),
)

it.live("rejects non-finite and out-of-range timestamps on session.stats", () =>
  Effect.gen(function* () {
    const get = yield* makeClient()

    for (const [query, field] of [
      ["from=NaN", "from"],
      ["to=NaN", "to"],
      ["from=Infinity", "from"],
      ["to=Infinity", "to"],
      ["from=-Infinity", "from"],
      ["to=1e20", "to"],
    ] as const) {
      const res = yield* get(`/api/experimental/session/stats?${query}`)
      expect(res.status).toBe(400)
      const err = Schema.decodeUnknownSync(InvalidRequestError)(res.body)
      expect(err.field).toBe(field)
    }
  }).pipe(Effect.scoped),
)

it.live("rejects unbounded date ranges on session.stats and accepts bounded ranges", () =>
  Effect.gen(function* () {
    const get = yield* makeClient()

    const wide = yield* get("/api/experimental/session/stats?from=-8640000000000000&to=8640000000000000")
    expect(wide.status).toBe(400)
    expect(Schema.decodeUnknownSync(InvalidRequestError)(wide.body).field).toBe("from")

    const openEnd = yield* get("/api/experimental/session/stats?from=0")
    expect(openEnd.status).toBe(400)
    expect(Schema.decodeUnknownSync(InvalidRequestError)(openEnd.body).field).toBe("from")

    const farFuture = yield* get("/api/experimental/session/stats?to=8640000000000000")
    expect(farFuture.status).toBe(400)
    expect(Schema.decodeUnknownSync(InvalidRequestError)(farFuture.body).field).toBe("to")

    const now = Date.now()
    const valid = yield* get(`/api/experimental/session/stats?from=${now - 86_400_000}&to=${now}`)
    expect(valid.status).toBe(200)
  }).pipe(Effect.scoped),
)

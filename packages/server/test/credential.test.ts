import { expect } from "bun:test"
import { Effect } from "effect"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

it.live("rejects empty or whitespace-only credential and integration IDs on create", () =>
  Effect.gen(function* () {
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const request = (path: string, method: string, body?: unknown) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request(`http://opencode.local${path}`, {
            method,
            headers: body === undefined ? undefined : { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          }),
        )
        return { status: response.status, body: response.status === 204 ? undefined : await response.json() }
      })

    const emptyIntegration = yield* request("/api/credential", "POST", {
      integrationID: "",
      value: { type: "key", key: "sk-test" },
    })
    expect(emptyIntegration.status).toBe(400)
    expect(emptyIntegration.body).toMatchObject({ _tag: "InvalidRequestError", field: "integrationID" })

    const blankIntegration = yield* request("/api/credential", "POST", {
      integrationID: "   ",
      value: { type: "key", key: "sk-test" },
    })
    expect(blankIntegration.status).toBe(400)
    expect(blankIntegration.body).toMatchObject({ _tag: "InvalidRequestError", field: "integrationID" })

    const emptyID = yield* request("/api/credential", "POST", {
      id: "",
      integrationID: "anthropic",
      value: { type: "key", key: "sk-test" },
    })
    expect(emptyID.status).toBe(400)
    expect(emptyID.body).toMatchObject({ _tag: "InvalidRequestError", field: "id" })

    const blankID = yield* request("/api/credential", "POST", {
      id: "   ",
      integrationID: "anthropic",
      value: { type: "key", key: "sk-test" },
    })
    expect(blankID.status).toBe(400)
    expect(blankID.body).toMatchObject({ _tag: "InvalidRequestError", field: "id" })

    expect((yield* request("/api/credential", "GET")).body.data).toEqual([])

    const created = yield* request("/api/credential", "POST", {
      id: "cred_custom",
      integrationID: "anthropic",
      value: { type: "key", key: "sk-test" },
    })
    expect(created.status).toBe(200)
    expect(created.body.data).toMatchObject({ id: "cred_custom", integrationID: "anthropic", active: true })

    const duplicate = yield* request("/api/credential", "POST", {
      id: "cred_custom",
      integrationID: "anthropic",
      value: { type: "key", key: "sk-test-2" },
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body).toMatchObject({ _tag: "ConflictError", resource: "cred_custom" })
  }).pipe(Effect.scoped),
)

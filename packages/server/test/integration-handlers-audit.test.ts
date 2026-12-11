import { expect } from "bun:test"
import { Plugin } from "@opencode/core/plugin"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { PluginUpdate } from "@opencode/core/plugin/update"
import { define } from "@opencode/plugin/effect/plugin"
import { Rpc } from "@opencode/schema/rpc"
import { Npm } from "@opencode/util/npm"
import { Context, Effect, Layer, Schema, Stream } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

const authorization = `Basic ${btoa("opencode:secret")}`

const makeRequest = (
  fetchFn: (input: string | URL, init?: RequestInit) => Promise<Response>,
  directory: string,
  method: "GET" | "POST",
  route: string,
  body?: unknown,
) =>
  Effect.promise(async (signal) => {
    const url = new URL(route, "http://opencode.local")
    url.searchParams.set("location[directory]", directory)
    const response = await fetchFn(url, {
      method,
      headers: {
        authorization,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
    const text = await response.text()
    return {
      status: response.status,
      headers: response.headers,
      body: text ? JSON.parse(text) : undefined,
    }
  })

it.live("integration.wellknown.add validates http(s) origins and canonicalizes before policy checks", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-integration-wellknown-")
    const server = yield* serveRoutes({
      password: "secret",
      database: { path: ":memory:" },
      models: { fetch: false },
      fs: { filewatcher: false },
      config: {
        directory: tmp.path,
        project: false,
        content: JSON.stringify({
          policies: [{ action: "integration.connect", resource: "https://ai.acme.com", effect: "deny" }],
        }),
      },
    })
    yield* server.pluginsLoaded(tmp.path)

    for (const url of [
      "",
      "not-a-url",
      "file:///etc/passwd",
      "https://user:pass@ai.acme.com",
      "https://ai.acme.com/some/path",
      "https://ai.acme.com/?foo=1",
    ]) {
      const invalid = yield* makeRequest(server.fetch, tmp.path, "POST", "/api/experimental/integration/wellknown", {
        url,
      })
      expect(invalid.status).toBe(400)
      expect(invalid.body).toMatchObject({
        _tag: "InvalidRequestError",
        field: "url",
        kind: "well_known_discovery",
      })
    }

    // Uppercase host, default port, and surrounding whitespace must not bypass the deny policy.
    const bypassed = yield* makeRequest(server.fetch, tmp.path, "POST", "/api/experimental/integration/wellknown", {
      url: "  https://AI.ACME.COM:443/  ",
    })
    expect(bypassed.status).toBe(400)
    expect(bypassed.body).toMatchObject({
      _tag: "InvalidRequestError",
      kind: "integration_policy",
    })
  }),
)

it.live("integration.connect.key and integration.oauth.connect reject missing integrations or methods with 400", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-integration-methods-")
    const server = yield* serveRoutes({
      password: "secret",
      database: { path: ":memory:" },
      models: { fetch: false },
      fs: { filewatcher: false },
      config: {
        directory: tmp.path,
        project: false,
        content: JSON.stringify({
          mcp: { servers: { wiki: { type: "remote", url: "http://127.0.0.1:9/mcp" } } },
        }),
      },
    })
    yield* server.pluginsLoaded(tmp.path)

    const listed = yield* makeRequest(server.fetch, tmp.path, "GET", "/api/integration")
    expect(listed.status).toBe(200)
    const mcp = (listed.body.data as Array<{ id: string; metadata?: { source?: string } }>).find(
      (item) => item.metadata?.source === "mcp",
    )
    expect(mcp).toBeDefined()

    // MCP OAuth integrations have no key method; connect.key should return 400 rather than 500.
    const noKey = yield* makeRequest(
      server.fetch,
      tmp.path,
      "POST",
      `/api/integration/${encodeURIComponent(mcp!.id)}/connect/key`,
      { key: "sk-test" },
    )
    expect(noKey.status).toBe(400)
    expect(noKey.body).toMatchObject({
      _tag: "InvalidRequestError",
      kind: "integration_method_not_found",
    })

    // Unknown integrationID on oauth.connect should return 400 rather than 500.
    const missingIntegration = yield* makeRequest(
      server.fetch,
      tmp.path,
      "POST",
      "/api/integration/nonexistent-integration/connect/oauth",
      { methodID: "nonexistent-method" },
    )
    expect(missingIntegration.status).toBe(400)
    expect(missingIntegration.body).toMatchObject({
      _tag: "InvalidRequestError",
      kind: "integration_not_found",
    })

    // Unknown methodID on an existing integration should return 400 rather than 500.
    const missingMethod = yield* makeRequest(
      server.fetch,
      tmp.path,
      "POST",
      `/api/integration/${encodeURIComponent(mcp!.id)}/connect/oauth`,
      { methodID: "missing-oauth-method" },
    )
    expect(missingMethod.status).toBe(400)
    expect(missingMethod.body).toMatchObject({
      _tag: "InvalidRequestError",
      field: "methodID",
      kind: "integration_method_not_found",
    })
  }),
)

it.live("plugin.update redacts internal update failure details and deduplicates targets", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-plugin-update-")
    const calls: string[] = []
    const pluginLayer = Layer.succeed(Plugin.Service, {
      list: () =>
        Effect.succeed([
          {
            id: Plugin.ID.make("pkg-demo"),
            source: { type: "package", target: "@example/demo" },
            state: { status: "active" },
            features: { server: true },
          },
        ]),
      gui: () => Effect.succeed(undefined),
      activate: () => Effect.void,
      awaitActivation: Effect.void,
      close: () => Effect.void,
      hold: () => Effect.succeed(Effect.void),
    })
    const updateLayer = Layer.succeed(PluginUpdate.Service, {
      check: () => Effect.succeed(false),
      update: (target) => {
        calls.push(target)
        const cause = Object.assign(new Error("git clone failed with private token ghp_secret123"), {
          stderr: "fatal: could not read from /home/secret/private-dir",
        })
        return Effect.fail(
          new Npm.InstallFailedError({
            add: [target],
            dir: "/var/private/opencode/cache",
            cause,
          }),
        )
      },
      changes: () => Stream.empty,
      intervals: () => Stream.empty,
    })

    const server = yield* serveRoutes(
      {
        password: "secret",
        database: { path: ":memory:" },
        models: { fetch: false },
        fs: { filewatcher: false },
        config: { directory: tmp.path, project: false, content: "{}" },
      },
      [Plugin.node.replace(pluginLayer), PluginUpdate.node.replace(updateLayer)],
    )

    const result = yield* makeRequest(server.fetch, tmp.path, "POST", "/api/plugin/update", {
      targets: ["@example/demo", "@example/demo", "@example/demo"],
    })
    expect(calls).toEqual(["@example/demo"])
    expect(result.status).toBe(503)
    expect(result.body).toEqual({
      _tag: "ServiceUnavailableError",
      service: "plugin",
      message: "Failed to update plugin packages: @example/demo. Check server logs for details.",
    })
  }),
)

it.live("rpc.call redacts invalid_output schema details so internal return values are not leaked", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-rpc-invalid-output-")
    const Leaky = Rpc.define({
      id: "leaky",
      methods: {
        secret: { input: Schema.String, output: Schema.Number },
      },
      events: {},
    })

    const server = yield* serveRoutes({
      password: "secret",
      database: { path: ":memory:" },
      models: { fetch: false },
      fs: { filewatcher: false },
      config: { directory: tmp.path, project: false, content: "{}" },
    })
    const sdk = Context.get(server.context, SdkPlugins.Service)
    yield* sdk.register(
      define({
        id: "leaky-rpc",
        effect: (ctx) =>
          ctx.rpc
            .register(Leaky, {
              // Return a string containing sensitive data when the output schema expects a number.
              secret: () => Effect.succeed("TOP_SECRET_INTERNAL_TOKEN" as unknown as number),
            })
            .pipe(Effect.asVoid, Effect.orDie),
      }),
    )
    yield* server.pluginsLoaded(tmp.path)

    const result = yield* makeRequest(server.fetch, tmp.path, "POST", "/api/rpc/leaky/secret", {
      input: "hello",
    })
    expect(result.status).toBe(500)
    expect(result.body).toEqual({
      _tag: "RpcInternalError",
      type: "rpc.invalid_output",
      message: "RPC returned invalid output. Check server logs for details.",
    })
  }),
)

it.live("mcp.client rejects non-WebSocket HTTP requests with 426 instead of crashing with 500", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-mcp-client-upgrade-")
    const server = yield* serveRoutes({
      password: "secret",
      database: { path: ":memory:" },
      models: { fetch: false },
      fs: { filewatcher: false },
      config: { directory: tmp.path, project: false, content: "{}" },
    })

    const url = new URL("/api/experimental/client-mcp", "http://opencode.local")
    url.searchParams.set("location[directory]", tmp.path)
    url.searchParams.set("name", "tui")
    const response = yield* Effect.promise(() =>
      server.fetch(url, {
        method: "GET",
        headers: { authorization },
      }),
    )

    expect(response.status).toBe(426)
    expect(response.headers.get("upgrade")).toBe("websocket")
  }),
)

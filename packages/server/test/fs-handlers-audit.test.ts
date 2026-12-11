import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Artifact } from "@opencode/core/artifact"
import { BlobStore } from "@opencode/core/blob-store"
import { FileSystem } from "@opencode/core/filesystem"
import { makeGlobalNode, makeLocationNode } from "@opencode/util/effect/app-node"
import { Effect, Layer, Stream } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const unsupportedBlob = (overrides: Partial<BlobStore.Interface>): BlobStore.Interface => ({
  supported: true,
  path: () => "",
  stage: () => Effect.void,
  release: () => Effect.void,
  write: () => Effect.fail(new BlobStore.UnavailableError({ message: "unused" })),
  get: (id) => Effect.fail(new BlobStore.NotFoundError({ id, message: `Blob not found: ${id}` })),
  list: () => Effect.succeed({ data: [], cursor: {} }),
  content: (id) => Effect.fail(new BlobStore.NotFoundError({ id, message: `Blob not found: ${id}` })),
  update: (id) => Effect.fail(new BlobStore.NotFoundError({ id, message: `Blob not found: ${id}` })),
  remove: (id) => Effect.fail(new BlobStore.NotFoundError({ id, message: `Blob not found: ${id}` })),
  ...overrides,
})

it.live("redacts internal BlobStore.UnavailableError details and normalizes empty content-type on blob.create", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-blob-audit-")
    const global = path.join(tmp.path, "global")
    yield* Effect.promise(() => fs.mkdir(global))

    const seenMimes: Array<string | undefined> = []
    const seenLimits: Array<number | undefined> = []
    let failWrite = true

    const handler = yield* ServerFetch.make(
      {
        database: { path: ":memory:" },
        config: { directory: global },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      {
        overrides: [
          BlobStore.node.replace(
            makeGlobalNode({
              service: BlobStore.Service,
              layer: Layer.succeed(
                BlobStore.Service,
                BlobStore.Service.of(
                  unsupportedBlob({
                    list: (input) => {
                      seenLimits.push(input?.limit)
                      return Effect.succeed({ data: [], cursor: {} })
                    },
                    write: (stream, options) => {
                      seenMimes.push(options?.mime)
                      if (failWrite) {
                        return Effect.fail(
                          new BlobStore.UnavailableError({
                            message:
                              "Could not store blob blob_000000000000AAAAAAAAAAAAAA: EACCES: open '/secret/host/blobs/blob.part'",
                          }),
                        )
                      }
                      return Stream.runDrain(stream).pipe(
                        Effect.as({
                          type: "file",
                          id: BlobStore.ID.create(),
                          mime: options?.mime ?? "application/octet-stream",
                          bytes: 4,
                          time: { created: 1, updated: 1 },
                        } satisfies BlobStore.Info),
                      )
                    },
                  }),
                ),
              ),
              deps: [],
            }),
          ),
        ],
      },
    )

    const failed = yield* Effect.promise(() =>
      handler(
        new Request("http://opencode.local/api/experimental/blob", {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: new Uint8Array([1, 2, 3, 4]),
        }),
      ),
    )
    expect(failed.status).toBe(503)
    const failedBody = yield* Effect.promise(() => failed.json())
    expect(failedBody).toEqual({
      _tag: "ServiceUnavailableError",
      service: "blob",
      message: "Blob storage is unavailable",
    })
    expect(JSON.stringify(failedBody)).not.toContain("/secret/host")
    expect(JSON.stringify(failedBody)).not.toContain("EACCES")

    failWrite = false
    const blankMime = yield* Effect.promise(() =>
      handler(
        new Request("http://opencode.local/api/experimental/blob", {
          method: "POST",
          headers: { "content-type": "   " },
          body: new Uint8Array([1, 2, 3, 4]),
        }),
      ),
    )
    expect(blankMime.status).toBe(200)
    expect(seenMimes.at(-1)).toBeUndefined()

    const listHuge = yield* Effect.promise(() =>
      handler(new Request("http://opencode.local/api/experimental/blob?limit=5000")),
    )
    expect(listHuge.status).toBe(200)
    expect(seenLimits.at(-1)).toBe(200)

    const listSmall = yield* Effect.promise(() =>
      handler(new Request("http://opencode.local/api/experimental/blob?limit=15")),
    )
    expect(listSmall.status).toBe(200)
    expect(seenLimits.at(-1)).toBe(15)
  }),
)

it.live("preserves unsupported-runtime message on blob.create when BlobStore is unsupported", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-blob-unsupported-")
    const global = path.join(tmp.path, "global")
    yield* Effect.promise(() => fs.mkdir(global))

    const handler = yield* ServerFetch.make(
      {
        database: { path: ":memory:" },
        config: { directory: global },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      {
        overrides: [
          BlobStore.node.replace(
            makeGlobalNode({
              service: BlobStore.Service,
              layer: BlobStore.unsupportedLayer,
              deps: [],
            }),
          ),
        ],
      },
    )

    const response = yield* Effect.promise(() =>
      handler(
        new Request("http://opencode.local/api/experimental/blob", {
          method: "POST",
          body: new Uint8Array([1, 2]),
        }),
      ),
    )
    expect(response.status).toBe(503)
    expect(yield* Effect.promise(() => response.json())).toEqual({
      _tag: "ServiceUnavailableError",
      service: "blob",
      message: "Blob storage is not supported in this runtime",
    })
  }),
)

it.live("redacts upstream cause messages from Artifact.ProviderError", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-artifact-audit-")
    const global = path.join(tmp.path, "global")
    yield* Effect.promise(() => fs.mkdir(global))

    const artifactID = Artifact.ID.create()
    const providerError = new Artifact.ProviderError({
      providerID: Artifact.ProviderID.make("s3"),
      cause: new Error("upstream 500 with token=sk_live_secret at /internal/bucket"),
    })

    const handler = yield* ServerFetch.make(
      {
        database: { path: ":memory:" },
        config: { directory: global },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      {
        overrides: [
          Artifact.node.replace(
            makeLocationNode({
              service: Artifact.Service,
              layer: Layer.succeed(
                Artifact.Service,
                Artifact.Service.of({
                  transform: () => Effect.die(new Error("unused")),
                  reload: () => Effect.void,
                  enabled: () => Effect.succeed(true),
                  providers: () => Effect.succeed([]),
                  prompts: () =>
                    Effect.die(new Error("unused")),
                  list: () => Effect.succeed([]),
                  create: () => Effect.fail(providerError),
                  get: () => Effect.fail(providerError),
                  info: () => Effect.fail(new Artifact.NotFoundError({ artifactID })),
                  update: () => Effect.fail(providerError),
                  remove: () => Effect.fail(providerError),
                  readLocalFile: () => Effect.fail(new Artifact.NotFoundError({ artifactID })),
                }),
              ),
              deps: [],
            }),
          ),
        ],
      },
    )

    const url = new URL(`/api/experimental/artifacts/${artifactID}`, "http://opencode.local")
    url.searchParams.set("location[directory]", tmp.path)
    const response = yield* Effect.promise(() => handler(new Request(url)))
    expect(response.status).toBe(503)
    const body = yield* Effect.promise(() => response.json())
    expect(body).toEqual({
      _tag: "ServiceUnavailableError",
      service: "s3",
      message: "Artifact provider s3 failed",
    })
    expect(JSON.stringify(body)).not.toContain("sk_live_secret")
    expect(JSON.stringify(body)).not.toContain("/internal/bucket")
  }),
)

it.live("clamps fs.find limit to 200", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-fs-find-audit-")
    const global = path.join(tmp.path, "global")
    yield* Effect.promise(() => fs.mkdir(global))

    const seenLimits: Array<number | undefined> = []

    const handler = yield* ServerFetch.make(
      {
        database: { path: ":memory:" },
        config: { directory: global },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      {
        overrides: [
          FileSystem.node.replace(
            makeLocationNode({
              service: FileSystem.Service,
              layer: Layer.succeed(
                FileSystem.Service,
                FileSystem.Service.of({
                  read: (input) => Effect.fail(new FileSystem.NotFoundError({ path: input.path })),
                  list: () => Effect.succeed([]),
                  find: (input) => {
                    seenLimits.push(input.limit)
                    return Effect.succeed([])
                  },
                  write: () => Effect.fail(new FileSystem.UnavailableError({ message: "unused" })),
                }),
              ),
              deps: [],
            }),
          ),
        ],
      },
    )

    const huge = new URL("/api/fs/find", "http://opencode.local")
    huge.searchParams.set("location[directory]", tmp.path)
    huge.searchParams.set("query", "index")
    huge.searchParams.set("limit", "999999")
    const hugeRes = yield* Effect.promise(() => handler(new Request(huge)))
    expect(hugeRes.status).toBe(200)
    expect(seenLimits.at(-1)).toBe(200)

    const small = new URL("/api/fs/find", "http://opencode.local")
    small.searchParams.set("location[directory]", tmp.path)
    small.searchParams.set("query", "index")
    small.searchParams.set("limit", "12")
    const smallRes = yield* Effect.promise(() => handler(new Request(small)))
    expect(smallRes.status).toBe(200)
    expect(seenLimits.at(-1)).toBe(12)
  }),
)

import { EnvSecret } from "@opencode/core/env-secret"
import { FileSystem } from "@opencode/core/filesystem"
import { Flag } from "@opencode/core/flag"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { AbsolutePath } from "@opencode/core/schema"
import { ForbiddenError, InvalidRequestError } from "@opencode/protocol/errors"
import type { ListQuery, RemoveQuery } from "@opencode/protocol/groups/env-secret"
import { Effect } from "effect"
import type { HttpServerRequest } from "effect/http"
import { HttpApiSchema } from "effect/http-api"

/** `secret.*` in the `server.experimental` group. Requires `experimental.env_secrets`. */
export const makeEnvSecret = Effect.gen(function* () {
  const secrets = yield* EnvSecret.Service
  const locations = yield* LocationServiceMap.Service

  const requireEnabled = Effect.suspend(() =>
    Effect.gen(function* () {
      const flags = yield* Flag.Service
      if (yield* flags.enabled("env_secrets")) return
      return yield* new ForbiddenError({
        message: "Environment secrets are disabled; enable experimental.env_secrets.",
      })
    }).pipe(
      // Environment secrets are global, so read `experimental.env_secrets` from the server's default Location rather
      // than a caller-supplied directory header or query parameter.
      Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(process.cwd()) }))),
      Effect.catchIf((error) => error instanceof FileSystem.DirectoryNotFoundError, Effect.die),
    ),
  )

  const mapInvalid = <A>(effect: Effect.Effect<A, EnvSecret.InvalidError>) =>
    effect.pipe(
      Effect.catchTag("EnvSecret.InvalidError", (error) =>
        Effect.fail(
          new InvalidRequestError({
            message: error.message,
            kind: "env_secret_invalid",
            ...(error.field === undefined ? {} : { field: error.field }),
          }),
        ),
      ),
    )

  return {
    list: Effect.fn("EnvSecretHandler.list")(function* (
      query: ListQuery,
      _request: HttpServerRequest.HttpServerRequest,
    ) {
      yield* requireEnabled
      return {
        data: yield* secrets.list({
          ...(query.projectID === undefined ? {} : { projectID: query.projectID }),
          ...(query.scope === undefined ? {} : { scope: query.scope }),
        }),
      }
    }),
    set: Effect.fn("EnvSecretHandler.set")(function* (
      payload: EnvSecret.SetInput,
      _request: HttpServerRequest.HttpServerRequest,
    ) {
      yield* requireEnabled
      return {
        data: yield* secrets.set(payload).pipe(mapInvalid),
      }
    }),
    remove: Effect.fn("EnvSecretHandler.remove")(function* (
      query: RemoveQuery,
      _request: HttpServerRequest.HttpServerRequest,
    ) {
      yield* requireEnabled
      yield* secrets
        .remove({
          name: query.name,
          scope: query.scope,
          ...(query.projectID === undefined ? {} : { projectID: query.projectID }),
        })
        .pipe(mapInvalid)
      return HttpApiSchema.NoContent.make()
    }),
  }
})

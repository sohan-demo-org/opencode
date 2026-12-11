import { Git } from "@opencode/core/git"
import { Worktree } from "@opencode/core/worktree"
import { Project } from "@opencode/core/project"
import { ProjectNotFoundError } from "@opencode/protocol/errors"
import { WorktreeError } from "@opencode/protocol/groups/worktree"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import path from "path"
import { Api } from "../api"

export const WorktreeHandler = HttpApiBuilder.group(Api, "server.worktree", (handlers) =>
  Effect.gen(function* () {
    const worktrees = yield* Worktree.Service
    return handlers
      .handle("worktree.list", (ctx) =>
        worktrees.list(ctx.query).pipe(Effect.catchTag("Project.NotFoundError", missingProject)),
      )
      .handle("worktree.create", (ctx) => {
        const error = validateCreateInput(ctx.payload)
        if (error) return Effect.fail(error)
        return worktrees.create(ctx.payload).pipe(badRequest)
      })
      .handle("worktree.remove", (ctx) => {
        const error = validateAbsolutePath(ctx.payload.directory, "directory")
        if (error) return Effect.fail(error)
        return worktrees.remove(ctx.payload).pipe(badRequest, Effect.as(HttpApiSchema.NoContent.make()))
      })
      .handle("worktree.refresh", (ctx) =>
        worktrees.refresh(ctx.payload).pipe(badRequest, Effect.as(HttpApiSchema.NoContent.make())),
      )
  }),
)

function worktreeError(message: string) {
  return new WorktreeError({ name: "WorktreeError", data: { message } })
}

function validateAbsolutePath(value: string, field: string) {
  if (value.includes("\u0000") || !path.isAbsolute(value))
    return worktreeError(`Invalid worktree ${field}: must be an absolute path`)
}

function validateCreateInput(payload: Worktree.CreateInput) {
  if (payload.name !== undefined) {
    if (
      payload.name.length === 0 ||
      payload.name === "." ||
      payload.name === ".." ||
      payload.name.includes("/") ||
      payload.name.includes("\\") ||
      payload.name.includes("\u0000")
    )
      return worktreeError("Invalid worktree name: must be a single path segment")
  }
  if (payload.directory !== undefined) {
    const error = validateAbsolutePath(payload.directory, "directory")
    if (error) return error
  }
  if (payload.from !== undefined) return validateAbsolutePath(payload.from, "from")
}

function badRequest<A, R>(effect: Effect.Effect<A, Worktree.Error, R>) {
  return effect.pipe(
    Effect.mapError((error) =>
      error._tag === "Project.NotFoundError"
        ? missingProject(error)
        : new WorktreeError({
            name: "WorktreeError",
            data: {
              message: message(error),
              forceRequired:
                error instanceof Git.WorktreeError || error instanceof Worktree.OperationError
                  ? error.forceRequired
                  : undefined,
            },
          }),
    ),
  )
}

function missingProject(error: Project.NotFoundError) {
  return new ProjectNotFoundError({ projectID: error.projectID, message: `Project not found: ${error.projectID}` })
}

function message(error: Exclude<Worktree.Error, Project.NotFoundError>) {
  if (error instanceof Worktree.SourceDirectoryNotFoundError)
    return error.directory
      ? `Cannot create a worktree from ${error.directory}: it is not a checkout of this project that supports worktrees, such as a git repository`
      : `Worktree source not found for project: ${error.projectID}`
  if (error instanceof Worktree.DestinationExistsError) return `Worktree destination already exists: ${error.directory}`
  if (error instanceof Worktree.DirectoryUnavailableError) return `Worktree directory unavailable: ${error.directory}`
  if (error instanceof Worktree.InvalidDirectoryError) return `Invalid worktree directory: ${error.directory}`
  if (error instanceof Worktree.StrategyUnavailableError) return `Worktree strategy unavailable: ${error.strategy}`
  return error.message
}

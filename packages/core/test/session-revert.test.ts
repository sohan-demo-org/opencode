import { $ } from "bun"
import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Deferred, Effect, Fiber, Layer, Schema } from "effect"
import { ChatCompletions } from "@opencode/ai/apis"
import { ai, LanguageModel } from "@opencode/ai/effect"
import { TestLLM } from "@opencode/ai/testing"
import { CodeMode, Tool } from "@opencode/codemode"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { CodeModeRepl } from "@opencode/core/codemode/repl"
import { Database } from "@opencode/core/database/database"
import { Job } from "@opencode/core/job"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath, RelativePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionInbox } from "@opencode/core/session/inbox"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionStep } from "@opencode/core/session/runner/step"
import { Snapshot } from "@opencode/core/snapshot"
import { Tool as SessionTool } from "@opencode/core/tool"
import { ToolOutput } from "@opencode/core/tool-output"
import { Money } from "@opencode/schema/money"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(
  Layer.merge(
    AppNodeBuilder.build(
      LayerNode.group([
        Database.node,
        Bus.node,
        CodeModeRepl.node,
        Job.node,
        SessionProjector.node,
        SessionInbox.node,
        Session.node,
        LocationServiceMap.node,
        ToolOutput.node,
      ]),
      [
        Bus.node.replace(Bus.configured({ persist: true })),
        Global.node.replace(tempGlobalLayer),
        SessionExecution.node.replace(SessionExecution.noopLayer),
        offlineModels,
      ],
    ),
    TestLLM.testLayer(),
  ),
)

describe("Session.revert files", () => {
  for (const fixture of [
    { edit: false, files: undefined, skipped: ["other.txt", "untracked.txt"] },
    { edit: false, files: false, skipped: undefined },
    { edit: true, files: undefined, skipped: ["other.txt", "untracked.txt"] },
  ]) {
    it.live(
      `preserves external edits (${fixture.edit ? "edit tool" : "read-only shell"}, files=${fixture.files})`,
      () =>
        Effect.gen(function* () {
          const tmp = yield* tmpdirScoped()
          const directory = path.join(tmp.path, "project")
          const own = path.join(directory, "own.txt")
          const other = path.join(directory, "other.txt")
          const untracked = path.join(directory, "untracked.txt")
          yield* Effect.promise(async () => {
            await fs.mkdir(directory)
            await Promise.all([fs.writeFile(own, "original\n"), fs.writeFile(other, "original\n")])
            await $`git init -q`.cwd(directory).quiet()
            await $`git -c core.fsmonitor=false add own.txt other.txt`.cwd(directory).quiet()
          })
          const session = yield* Session.Service
          const db = (yield* Database.Service).db
          const bus = yield* Bus.Service
          const llm = yield* TestLLM.Test
          const created = yield* session.create({
            location: { directory: AbsolutePath.make(directory) },
            permissions: [{ action: "*", resource: "*", effect: "allow" }],
          })
          const prompt = yield* session.prompt({ sessionID: created.id, text: "Use a tool", resume: false })
          yield* SessionInbox.promote(db, bus, created.id, "steer")
          yield* Effect.gen(function* () {
            const plugins = yield* Plugin.Service
            yield* plugins.awaitActivation
            const registry = yield* SessionTool.Service
            const tools = yield* registry.snapshot(undefined, { tools: { direct: new Set(["edit"]) } })
            const steps = yield* SessionStep.make
            const model = SessionRunnerModel.resolved(
              LanguageModel.make({
                id: "test-model",
                provider: "test",
                api: ChatCompletions.with({ baseURL: "https://api.openai.com/v1", metadataKey: "openai" }),
              }),
              {
                capabilities: { tools: true, input: ["text"], output: ["text"] },
                limit: { context: 100_000, output: 1_000 },
                cost: [],
              },
            )
            yield* llm.push(
              fixture.edit
                ? TestLLM.toolCall("call-file", "edit", { path: "own.txt", oldString: "original", newString: "edited" })
                : TestLLM.toolCall("call-file", "shell", { command: "ls", description: "list" }),
            )
            yield* steps.attempt({
              isLocationClosed: () => false,
              sessionID: created.id,
              assistantMessageID: SessionMessage.ID.create(),
              agent: Agent.defaultID,
              model,
              prepared: {
                retry: () => Effect.void,
                request: ai.request({ model: model.model, prompt: "Run one tool" }),
                options: {},
                executeTool: (call) =>
                  Effect.gen(function* () {
                    yield* Effect.promise(() =>
                      Promise.all([fs.writeFile(other, "external edit\n"), fs.writeFile(untracked, "external new\n")]),
                    )
                    if (fixture.edit) return yield* tools.execute(call)
                    const result = yield* Effect.promise(() => $`ls`.cwd(directory).text())
                    return { content: [{ type: "text" as const, text: result }] }
                  }),
              },
              retry: () => Effect.succeed({ retry: false }),
              recoverContinuation: true,
              recoverOverflow: Effect.succeed(false),
              recoverSignature: Effect.succeed(false),
            })
          }).pipe(Effect.provide(LocationServiceMap.Service.get(created.location)))

          expect(yield* Effect.promise(() => fs.readFile(own, "utf8"))).toBe(fixture.edit ? "edited\n" : "original\n")
          const revert = yield* session.revert.stage({
            sessionID: created.id,
            messageID: prompt.id,
            files: fixture.files,
          })
          expect(revert.skippedFiles?.map(String)).toEqual(fixture.skipped)
          expect(revert.files?.map((file) => file.file)).toEqual(fixture.edit ? ["own.txt"] : [])
          expect(yield* Effect.promise(() => fs.readFile(own, "utf8"))).toBe("original\n")
          expect(yield* Effect.promise(() => fs.readFile(other, "utf8"))).toBe("external edit\n")
          expect(yield* Effect.promise(() => fs.readFile(untracked, "utf8"))).toBe("external new\n")
        }),
    )
  }

  it.live(
    "undoes and restores a file rename without losing either path",
    () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const directory = path.join(tmp.path, "project")
        const original = path.join(directory, "old name.txt")
        const renamed = path.join(directory, "new name.txt")
        yield* Effect.promise(async () => {
          await fs.mkdir(directory)
          await Bun.write(original, "Preserve this content.\n")
          await Bun.write(path.join(directory, "unrelated.txt"), "Unrelated content.\n")
          await $`git init -q`.cwd(directory).quiet()
          await $`git -c core.fsmonitor=false add .`.cwd(directory).quiet()
        })

        const session = yield* Session.Service
        const database = yield* Database.Service
        const bus = yield* Bus.Service
        const created = yield* session.create({ location: { directory: AbsolutePath.make(directory) } })
        const prompt = yield* session.prompt({ sessionID: created.id, text: "Rename the file", resume: false })
        yield* SessionInbox.promote(database.db, bus, created.id, "steer")

        yield* Effect.gen(function* () {
          const plugins = yield* Plugin.Service
          yield* plugins.awaitActivation
          const snapshot = yield* Snapshot.Service
          const before = yield* snapshot.capture()
          if (!before) throw new Error("Initial snapshot missing")
          const assistantMessageID = SessionMessage.ID.create()
          yield* bus.publish(SessionEvent.Step.Started, {
            sessionID: created.id,
            assistantMessageID,
            agent: Agent.defaultID,
            model: { id: Model.ID.make("test-model"), providerID: Provider.ID.make("test-provider") },
            snapshot: before,
            started: 0,
          })
          yield* Effect.promise(() => fs.rename(original, renamed))
          const after = yield* snapshot.capture()
          if (!after) throw new Error("Renamed snapshot missing")
          yield* bus.publish(SessionEvent.Step.Ended, {
            sessionID: created.id,
            assistantMessageID,
            finish: "stop",
            cost: Money.USD.zero,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            snapshot: after,
            files: yield* snapshot.files({ from: before, to: after }),
            ownedFiles: [RelativePath.make("old name.txt"), RelativePath.make("new name.txt")],
          })

          yield* Effect.promise(() => Bun.write(path.join(directory, "unrelated.txt"), "Keep this later edit.\n"))
          const reverted = yield* session.revert.stage({ sessionID: created.id, messageID: prompt.id })
          expect({
            original: yield* Effect.promise(() => Bun.file(original).exists()),
            renamed: yield* Effect.promise(() => Bun.file(renamed).exists()),
          }).toEqual({ original: true, renamed: false })
          expect(yield* Effect.promise(() => Bun.file(original).text())).toBe("Preserve this content.\n")
          expect(reverted.files?.map((file) => [file.file, file.status])).toEqual([
            ["new name.txt", "deleted"],
            ["old name.txt", "added"],
          ])
          expect(yield* Effect.promise(() => Bun.file(path.join(directory, "unrelated.txt")).text())).toBe(
            "Keep this later edit.\n",
          )

          yield* session.revert.clear(created.id)
          expect(yield* Effect.promise(() => Bun.file(original).exists())).toBe(false)
          expect(yield* Effect.promise(() => Bun.file(renamed).text())).toBe("Preserve this content.\n")
          expect(yield* Effect.promise(() => Bun.file(path.join(directory, "unrelated.txt")).text())).toBe(
            "Keep this later edit.\n",
          )
          expect((yield* session.get(created.id)).revert).toBeUndefined()
        }).pipe(Effect.provide(LocationServiceMap.Service.get(created.location)))
      }),
    // Real Location/plugin startup and Git snapshots can exceed five seconds under CI load.
    { timeout: 15_000 },
  )

  it.live(
    "cancels user-backgrounded and directly backgrounded REPL jobs on revert without touching non-REPL jobs",
    () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const session = yield* Session.Service
        const database = yield* Database.Service
        const bus = yield* Bus.Service
        const jobs = yield* Job.Service
        const repl = yield* CodeModeRepl.Service
        const created = yield* session.create({ location: { directory: AbsolutePath.make(tmp.path) } })
        const prompt = yield* session.prompt({ sessionID: created.id, text: "seed", resume: false })
        yield* SessionInbox.promote(database.db, bus, created.id, "steer")

        const userStarted = yield* Deferred.make<void>()
        const directStarted = yield* Deferred.make<void>()
        const runtime = CodeMode.make({
          tools: {
            waitUser: Tool.make({
              description: "wait",
              input: Schema.Struct({}),
              execute: () => Deferred.succeed(userStarted, undefined).pipe(Effect.andThen(Effect.never)),
            }),
            waitDirect: Tool.make({
              description: "wait",
              input: Schema.Struct({}),
              execute: () => Deferred.succeed(directStarted, undefined).pipe(Effect.andThen(Effect.never)),
            }),
          },
        })

        const userRunID = "cm_user_bg"
        const directRunID = "cm_direct_bg"
        const plainRunID = "cm_plain_bg"
        try {
          yield* jobs.start({
            id: userRunID,
            type: "codemode",
            title: "user bg repl",
            recovery: { kind: "codemode", sessionID: created.id, jobID: userRunID },
            run: repl
              .program({
                db: database.db,
                sessionID: created.id,
                messageID: prompt.id,
                runID: userRunID,
                runtime,
                extensions: [],
                modeKey: "full:plain",
                code: "await tools.waitUser({})",
                bindings: undefined,
              })
              .run()
              .pipe(Effect.as("")),
          })
          const blocker = yield* jobs
            .block({ id: userRunID, sessionID: created.id })
            .pipe(Effect.forkScoped({ startImmediately: true }))
          yield* Deferred.await(userStarted)
          // Ensure Session.background marks active REPL runs immediately before any waiter handles the wake.
          yield* session.background(created.id)
          expect(repl.backgroundRuns(created.id)).toContain(userRunID)
          expect(yield* Fiber.join(blocker)).toMatchObject({ type: "backgrounded" })

          yield* jobs.start({
            id: directRunID,
            type: "codemode",
            title: "direct bg repl",
            recovery: { kind: "codemode", sessionID: created.id, jobID: directRunID },
            run: repl
              .program({
                db: database.db,
                sessionID: created.id,
                messageID: prompt.id,
                runID: directRunID,
                runtime,
                extensions: [],
                modeKey: "full:plain",
                code: "await tools.waitDirect({})",
                bindings: undefined,
              })
              .run()
              .pipe(Effect.as("")),
          })
          yield* Deferred.await(directStarted)
          // Background directly without calling repl.markBackground.
          yield* jobs.background(directRunID)
          expect(repl.backgroundRuns(created.id)).not.toContain(directRunID)

          yield* jobs.start({
            id: plainRunID,
            type: "codemode",
            title: "non-repl bg",
            recovery: { kind: "codemode", sessionID: created.id, jobID: plainRunID },
            background: true,
            run: Effect.never,
          })

          yield* session.revert.stage({ sessionID: created.id, messageID: prompt.id, files: false })

          expect((yield* jobs.get(userRunID))?.status).toBe("cancelled")
          expect((yield* jobs.get(directRunID))?.status).toBe("cancelled")
          expect((yield* jobs.get(plainRunID))?.status).toBe("running")
        } finally {
          yield* jobs.cancel(userRunID, { quiet: true })
          yield* jobs.cancel(directRunID, { quiet: true })
          yield* jobs.cancel(plainRunID, { quiet: true })
          repl.forget(created.id)
        }
      }).pipe(Effect.scoped),
  )
})

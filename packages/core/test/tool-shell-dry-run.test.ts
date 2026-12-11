import fs from "fs/promises"
import os from "os"
import path from "path"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { makeGlobalNode, makeLocationNode } from "@opencode/util/effect/app-node"
import { filesystem } from "@opencode/util/effect/app-node-platform"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { CodeModeJob } from "@opencode/core/codemode/job"
import { CodeModeTool } from "@opencode/core/codemode/tool"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { Environment } from "@opencode/core/environment/index"
import { FileAccess } from "@opencode/core/file-access"
import { Flag } from "@opencode/core/flag"
import { Job } from "@opencode/core/job"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Permission } from "@opencode/core/permission"
import { PersistentPty } from "@opencode/core/persistent-pty"
import { Plugin } from "@opencode/core/plugin"
import { PluginSupervisor } from "@opencode/core/plugin/supervisor"
import { Provider } from "@opencode/core/provider"
import { RipgrepBinary } from "@opencode/core/ripgrep/binary"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionStore } from "@opencode/core/session/store"
import { Shell } from "@opencode/core/shell"
import { ShellSelect } from "@opencode/core/shell/select"
import { CallID, Service, durablePhases, node } from "@opencode/core/tool"
import type { Interface } from "@opencode/core/tool"
import { ShellTool } from "@opencode/core/tool/plugin/shell"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { disabledPersistentPtyLayer } from "./fixture/persistent-pty"
import { withTempDir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { executeTool, noToolCalls, registerToolPlugin, toolIdentity } from "./lib/tool"

const isWindows = process.platform === "win32"
const sessionID = Session.ID.make("ses_shell_dry_run_test")
const sessionModel = Model.Ref.make({ id: Model.ID.make("test"), providerID: Provider.ID.make("test") })
const assertions: Permission.AssertInput[] = []

const permission = permissionLayer({
  assert: (input) =>
    Effect.sync(() => {
      assertions.push(input)
    }),
})

const executionNode = makeGlobalNode({
  service: SessionExecution.Service,
  layer: Layer.succeed(
    SessionExecution.Service,
    SessionExecution.Service.of({
      active: Effect.succeed(new Set()),
      isActive: () => Effect.succeed(false),
      resume: () => Effect.void,
      wake: () => Effect.void,
      interrupt: () => Effect.succeed(false),
      awaitIdle: () => Effect.void,
    }),
  ),
  deps: [SessionStore.node],
})

const shellPluginSupervisor = makeLocationNode({
  name: "test/shell-dry-run-plugins",
  layer: Layer.effectDiscard(registerToolPlugin(ShellTool.Plugin)),
  deps: [
    Agent.node,
    Config.node,
    Environment.node,
    FileAccess.node,
    Flag.node,
    Permission.node,
    Session.node,
    Job.node,
    Location.node,
    Shell.node,
    RipgrepBinary.node,
    Shell.daemonNode,
    ShellSelect.node,
    Bus.node,
    node,
  ],
})

const nodes = LayerNode.group([
  PersistentPty.node,
  Shell.daemonNode,
  Database.node,
  Bus.node,
  Job.node,
  Session.node,
  SessionExecution.node,
  LocationServiceMap.node,
  filesystem,
  FSUtil.node,
  Global.node,
])

const ripgrepDirectory = path.join(os.tmpdir(), "opencode-shell-dry-run-test-ripgrep")
const ripgrep = RipgrepBinary.node.replace(
  Layer.succeed(
    RipgrepBinary.Service,
    RipgrepBinary.Service.of({
      filepath: Effect.succeed(path.join(ripgrepDirectory, "rg")),
      installed: Effect.succeed(path.join(ripgrepDirectory, "rg")),
    }),
  ),
)

const shellLayer = AppNodeBuilder.build(nodes, [
  SessionExecution.node.replace(executionNode),
  ripgrep,
  Permission.node.replace(permission),
  Global.node.replace(tempGlobalLayer),
  offlineModels,
  PersistentPty.node.replace(disabledPersistentPtyLayer),
  PluginSupervisor.node.replace(shellPluginSupervisor),
])

const it = testEffect(shellLayer.pipe(Layer.provide(Layer.succeed(Flag.Overrides, undefined))))
const dryRunFlagIt = testEffect(shellLayer.pipe(Layer.provide(Layer.succeed(Flag.Overrides, "shell_dry_run"))))
const codeModeIt = testEffect(shellLayer.pipe(Layer.provide(Layer.succeed(Flag.Overrides, "full_codemode"))))

const createMarkerCommand = (file: string) =>
  isWindows ? `Set-Content -Path '${file}' -Value 'executed'` : `printf executed > '${file}'`

const exists = (file: string) =>
  fs
    .access(file)
    .then(() => true)
    .catch(() => false)

const withSession = <A, E, R>(
  directory: string,
  body: (registry: Interface) => Effect.Effect<A, E, R>,
  options?: { readonly permissions?: Permission.Ruleset },
) =>
  Effect.gen(function* () {
    assertions.length = 0
    const sessions = yield* Session.Service
    const location = Location.Ref.make({ directory: AbsolutePath.make(directory) })
    yield* sessions.create({
      id: sessionID,
      title: "shell dry-run test",
      location,
      model: sessionModel,
      ...(options?.permissions ? { permissions: options.permissions } : {}),
    })
    const locations = yield* LocationServiceMap.Service
    const locationLayer = locations.get(location)
    return yield* Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      yield* plugins.awaitActivation
      const registry = yield* Service
      return yield* body(registry)
    }).pipe(Effect.provide(locationLayer), Effect.ensuring(locations.invalidate(location)))
  })

describe("ShellTool dry-run mode", () => {
  it.live("previews a command without executing it when dryRun is true", () =>
    withTempDir((tmp) =>
      withSession(tmp.path, (registry) =>
        Effect.gen(function* () {
          const marker = path.join(tmp.path, "should-not-exist.txt")
          const command = createMarkerCommand(marker)
          const result = yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-dry-run-basic",
              name: "shell",
              input: { command, dryRun: true },
            },
          })
          expect(result.status).toBe("completed")
          expect(yield* Effect.promise(() => exists(marker))).toBe(false)
          expect(assertions).toEqual([])
          expect(yield* Shell.Service.use((shell) => shell.list())).toEqual([])
          expect(result.metadata).toEqual({
            status: "completed",
            truncated: false,
            dryRun: true,
            output: expect.stringContaining("[dry-run] Command not executed."),
          })
          expect(result.output).toMatchObject({
            dryRun: true,
            exitCode: null,
            wallTimeSeconds: 0,
          })
          expect(result.output).not.toHaveProperty("shellID")
          const text = (result.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("\n")
          expect(text).toContain("[dry-run] Command not executed.")
          expect(text).toContain(`Command: ${command}`)
          expect(text).toContain(`Working directory: ${tmp.path}`)
          expect(text).toContain("Shell: ")
          expect(text).toContain("Mode: foreground (timeout: 120s)")
        }),
      ),
    ),
  )

  it.live("resolves and validates workdir in dry-run mode", () =>
    withTempDir((tmp) =>
      withSession(tmp.path, (registry) =>
        Effect.gen(function* () {
          const nested = path.join(tmp.path, "subdir")
          yield* Effect.promise(() => fs.mkdir(nested))
          const ok = yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-dry-run-workdir-ok",
              name: "shell",
              input: { command: "echo hello", workdir: "subdir", dryRun: true },
            },
          })
          expect(ok.status).toBe("completed")
          const text = (ok.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("\n")
          expect(text).toContain(`Working directory: ${nested}`)

          const missing = yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-dry-run-workdir-missing",
              name: "shell",
              input: { command: "echo hello", workdir: "does-not-exist", dryRun: true },
            },
          })
          expect(missing.status).toBe("error")
          expect(missing.error?.message).toContain("Working directory does not exist")
        }),
      ),
    ),
  )

  it.live("evaluates permissions without prompting and rejects unverifiable commands when a deny rule exists", () =>
    withTempDir((tmp) =>
      withSession(
        tmp.path,
        (registry) =>
          Effect.gen(function* () {
            const allowed = yield* executeTool(registry, {
              sessionID,
              ...toolIdentity,
              call: {
                type: "tool-call",
                id: "call-dry-run-perm-allow",
                name: "shell",
                input: { command: "git status", dryRun: true },
              },
            })
            expect(allowed.status).toBe("completed")
            expect(allowed.content?.[0]).toMatchObject({
              type: "text",
              text: expect.stringContaining("- shell: git status (allow)"),
            })

            const denied = yield* executeTool(registry, {
              sessionID,
              ...toolIdentity,
              call: {
                type: "tool-call",
                id: "call-dry-run-perm-deny",
                name: "shell",
                input: { command: "rm -rf build", dryRun: true },
              },
            })
            expect(denied.status).toBe("completed")
            expect(denied.content?.[0]).toMatchObject({
              type: "text",
              text: expect.stringContaining("- shell: rm -rf build (deny)"),
            })

            const asked = yield* executeTool(registry, {
              sessionID,
              ...toolIdentity,
              call: {
                type: "tool-call",
                id: "call-dry-run-perm-ask",
                name: "shell",
                input: { command: "echo hello", dryRun: true },
              },
            })
            expect(asked.status).toBe("completed")
            expect(asked.content?.[0]).toMatchObject({
              type: "text",
              text: expect.stringContaining("- shell: echo hello (ask)"),
            })

            const unverifiable = yield* executeTool(registry, {
              sessionID,
              ...toolIdentity,
              call: {
                type: "tool-call",
                id: "call-dry-run-unverifiable",
                name: "shell",
                input: { command: "alias p=true; echo hi", dryRun: true },
              },
            })
            expect(unverifiable.status).toBe("error")
            expect(unverifiable.error?.message).toContain("Portable shell scanner cannot analyze command")
            expect(assertions).toEqual([])
          }),
        {
          permissions: [
            { action: "shell", resource: "*", effect: "ask" },
            { action: "shell", resource: "git status", effect: "allow" },
            { action: "shell", resource: "rm *", effect: "deny" },
          ],
        },
      ),
    ),
  )

  it.live("still executes normally when dryRun is omitted and shell_dry_run flag is off", () =>
    withTempDir((tmp) =>
      withSession(tmp.path, (registry) =>
        Effect.gen(function* () {
          const marker = path.join(tmp.path, "executed.txt")
          const result = yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-normal-exec",
              name: "shell",
              input: { command: createMarkerCommand(marker) },
            },
          })
          expect(result.status).toBe("completed")
          expect(yield* Effect.promise(() => exists(marker))).toBe(true)
          expect(result.metadata).not.toHaveProperty("dryRun")
          expect(result.output).toMatchObject({ exitCode: 0 })
        }),
      ),
    ),
  )

  dryRunFlagIt.live("forces dry-run mode for all shell calls when shell_dry_run flag is enabled", () =>
    withTempDir((tmp) =>
      withSession(tmp.path, (registry) =>
        Effect.gen(function* () {
          const marker = path.join(tmp.path, "flag-blocked.txt")
          const command = createMarkerCommand(marker)
          const implicit = yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-flag-implicit",
              name: "shell",
              input: { command },
            },
          })
          expect(implicit.status).toBe("completed")
          expect(implicit.metadata).toMatchObject({ dryRun: true })
          expect(yield* Effect.promise(() => exists(marker))).toBe(false)

          // Model passing dryRun: false cannot bypass the global shell_dry_run flag.
          const forced = yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-flag-forced",
              name: "shell",
              input: { command, dryRun: false },
            },
          })
          expect(forced.status).toBe("completed")
          expect(forced.metadata).toMatchObject({ dryRun: true })
          expect(yield* Effect.promise(() => exists(marker))).toBe(false)
        }),
      ),
    ),
  )

  it.live("enables dry-run mode via experimental.shell_dry_run in opencode.json", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          fs.writeFile(
            path.join(tmp.path, "opencode.json"),
            JSON.stringify({ experimental: { shell_dry_run: true } }),
          ),
        )
        return yield* withSession(tmp.path, (registry) =>
          Effect.gen(function* () {
            const marker = path.join(tmp.path, "config-blocked.txt")
            const result = yield* executeTool(registry, {
              sessionID,
              ...toolIdentity,
              call: {
                type: "tool-call",
                id: "call-config-dry-run",
                name: "shell",
                input: { command: createMarkerCommand(marker) },
              },
            })
            expect(result.status).toBe("completed")
            expect(result.metadata).toMatchObject({ dryRun: true })
            expect(yield* Effect.promise(() => exists(marker))).toBe(false)
          }),
        )
      }),
    ),
  )

  it.live("does not start a background job when background and dryRun are both true", () =>
    withTempDir((tmp) =>
      withSession(tmp.path, (registry) =>
        Effect.gen(function* () {
          const jobs = yield* Job.Service
          const result = yield* executeTool(registry, {
            sessionID,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-dry-run-bg",
              name: "shell",
              input: { command: "sleep 60", background: true, dryRun: true },
            },
          })
          expect(result.status).toBe("completed")
          expect(result.metadata).toMatchObject({ status: "completed", dryRun: true })
          expect(result.output).not.toHaveProperty("shellID")
          expect(result.content?.[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining("Mode: background"),
          })
          expect(yield* jobs.runningBackground).toEqual([])
          expect(yield* jobs.backgroundJobs).toEqual([])
        }),
      ),
    ),
  )

  codeModeIt.live("supports dryRun in Code Mode shell calls", () =>
    withTempDir((tmp) =>
      withSession(tmp.path, (registry) =>
        Effect.gen(function* () {
          const marker = path.join(tmp.path, "codemode-blocked.txt")
          const command = createMarkerCommand(marker)
          const sessions = yield* Session.Service
          const jobs = yield* CodeModeJob.make(yield* Job.Service, sessions.synthetic, yield* Effect.scope)
          const result = yield* executeTool(
            registry,
            {
              sessionID,
              ...toolIdentity,
              call: {
                type: "tool-call",
                id: "call-codemode-dry-run",
                name: "execute",
                input: {
                  code: `return await tools.shell({ command: ${JSON.stringify(command)}, dryRun: true })`,
                },
              },
            },
            { mode: { full: true, agents: false }, services: yield* CodeModeTool.services },
          ).pipe(Effect.provideService(CodeModeJob.Current, jobs))
          expect(result.status).toBe("completed")
          expect(yield* Effect.promise(() => exists(marker))).toBe(false)
          const text = (result.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("\n")
          expect(text).toContain("dryRun")
          expect(text).toContain("true")
          const toolCalls = (result.metadata as { toolCalls?: Array<{ tool?: string; metadata?: Record<string, unknown> }> })
            ?.toolCalls
          expect(toolCalls?.[0]?.tool).toBe("shell")
          expect(toolCalls?.[0]?.metadata).toMatchObject({
            dryRun: true,
            status: "completed",
            output: expect.stringContaining("[dry-run] Command not executed."),
          })
        }),
      ),
    ),
  )

  it.live("supports durable start/wait and start/cancel without spawning", () =>
    withTempDir((tmp) =>
      withSession(tmp.path, (registry) =>
        Effect.gen(function* () {
          const info = (yield* registry.list()).find((item) => item.name === "shell")
          expect(info).toBeDefined()
          const phases = durablePhases(info!.execute)
          expect(phases).toBeDefined()
          const context = {
            sessionID,
            ...toolIdentity,
            id: CallID.make("call-durable-dry-run"),
            progress: () => Effect.void,
            tool: noToolCalls,
          }
          const started = yield* phases!.start({ command: "echo durable", dryRun: true }, context)
          const waited = yield* phases!.wait(started, context)
          expect(waited.metadata).toMatchObject({ dryRun: true, status: "completed" })
          expect(waited.output).toMatchObject({ dryRun: true, exitCode: null })
          yield* phases!.cancel(started, context)
          expect(yield* Shell.Service.use((shell) => shell.list())).toEqual([])
        }),
      ),
    ),
  )
})

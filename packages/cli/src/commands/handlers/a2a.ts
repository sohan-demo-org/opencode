import { once } from "node:events"
import { createServer } from "node:http"
import {
  A2A_PROTOCOL_VERSION,
  AGENT_CARD_PATH,
  AgentCard,
  TaskState,
  type Part,
  type SendMessageRequest,
} from "@a2a-js/sdk"
import { ContentTypeNotSupportedError, UnsupportedOperationError } from "@a2a-js/sdk/errors"
import {
  AgentEvent,
  DefaultRequestHandler,
  InMemoryTaskStore,
  type AgentExecutor,
  type ServerCallContext,
} from "@a2a-js/sdk/server"
import { jsonRpcHandler, UserBuilder } from "@a2a-js/sdk/server/express"
import { Service } from "@opencode/client/effect/service"
import { OpenCode, type OpenCodeClient } from "@opencode/client/promise"
import { ServerAuth } from "@opencode/server/auth"
import { basicCredential, WWW_AUTHENTICATE } from "@opencode/server/middleware/authorization"
import { noTimeoutFetch } from "@opencode/util/no-timeout-fetch"
import { Effect, Option, Redacted } from "effect"
import express from "express"
import { Env } from "../../env"
import { Runtime } from "../../framework/runtime"
import { executeNonInteractivePrompt } from "../../run/noninteractive"
import { waitForPlugins } from "../../services/plugin-startup"
import { Standalone } from "../../services/standalone"
import { OPENCODE_VERSION } from "../../version"
import { Commands } from "../commands"

export default Runtime.handler(
  Commands.commands.a2a,
  Effect.fnUntraced(function* (input) {
    const password = yield* Env.password
    const endpoint = yield* Standalone.start({ env: { OPENCODE_A2A_SERVER: "1" } })
    const auth = {
      username: endpoint.auth.username,
      password: Option.map(Option.fromUndefinedOr(password), Redacted.value),
    }
    const requirePassword = ServerAuth.required(auth)
    const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint), fetch: noTimeoutFetch })
    const directory = process.cwd()
    const flags = yield* Effect.tryPromise((signal) =>
      client.experimental.flag.get({ location: { directory } }, { signal }),
    )
    if (!flags.data.a2a)
      return yield* Effect.fail(
        new Error("A2A is disabled. Enable it with OPENCODE_FLAGS=a2a or experimental.a2a: true."),
      )
    yield* waitForPlugins(client, directory)
    const executor = makeExecutor(client, directory)
    const app = express()
    const server = yield* Effect.acquireRelease(
      Effect.sync(() => createServer(app)),
      (server) =>
        Effect.promise(async () => {
          server.close()
          server.closeAllConnections()
          await executor.stop()
        }),
    )
    const url = yield* Effect.tryPromise(async () => {
      server.listen(input.port, "127.0.0.1")
      await once(server, "listening")
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("A2A listener did not bind to a TCP port")
      return `http://127.0.0.1:${address.port}/`
    })
    const card = agentCard(Option.getOrElse(input.url, () => url), requirePassword)
    const requestHandler = new TextRequestHandler(card, new InMemoryTaskStore(), executor)
    app.use((req, res, next) => {
      if (req.headers.origin || !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host ?? "")) {
        res.sendStatus(403)
        return
      }
      next()
    })
    app.get(`/${AGENT_CARD_PATH}`, (_req, res) => {
      res.setHeader("Cache-Control", "public, max-age=3600")
      res.json(AgentCard.toJSON(card))
    })
    if (requirePassword)
      app.use(async (req, res, next) => {
        const credential = Effect.runSync(basicCredential(req.headers.authorization))
        if (!ServerAuth.authorized(credential, auth)) {
          res.setHeader("WWW-Authenticate", WWW_AUTHENTICATE)
          res.sendStatus(401)
          return
        }
        if (ServerAuth.verifySession(Redacted.value(credential.password), auth)) {
          // Only the private server has the live managed policy. Probe it as paired, not with the lease password.
          const token = ServerAuth.issueSession({
            username: endpoint.auth.username,
            password: Option.some(endpoint.auth.password),
          })
          const access = token
            ? await fetch(new URL("/api/info", endpoint.url), {
                headers: Service.headers({ ...endpoint, auth: { ...endpoint.auth, password: token } }),
                redirect: "error",
                signal: AbortSignal.timeout(5_000),
              }).catch(() => undefined)
            : undefined
          if (access?.status === 403) {
            res
              .status(403)
              .type("json")
              .send(await access.text())
            return
          }
          await access?.body?.cancel()
          if (!access?.ok) {
            res.sendStatus(503)
            return
          }
        }
        next()
      })
    app.use(jsonRpcHandler({ requestHandler, userBuilder: UserBuilder.noAuthentication }))
    console.log(`A2A listening on ${url}`)
    return yield* Effect.never
  }),
)

function agentCard(url: string, requirePassword: boolean): AgentCard {
  return {
    name: "OpenCode",
    description: "Coding agent working in the directory where OpenCode was started.",
    version: OPENCODE_VERSION,
    provider: undefined,
    supportedInterfaces: [{ url, protocolBinding: "JSONRPC", protocolVersion: A2A_PROTOCOL_VERSION, tenant: "" }],
    capabilities: { streaming: true, extensions: [] },
    securitySchemes: requirePassword
      ? {
          basic: {
            scheme: {
              $case: "httpAuthSecurityScheme",
              value: {
                scheme: "basic",
                description: "OpenCode server password (username: opencode)",
                bearerFormat: "",
              },
            },
          },
        }
      : {},
    securityRequirements: requirePassword ? [{ schemes: { basic: { list: [] } } }] : [],
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      {
        id: "coding",
        name: "Coding",
        description: "Read, explain, edit, and test code in the configured project.",
        tags: ["coding", "development"],
        examples: ["Add a unit test for the parser."],
        inputModes: ["text/plain"],
        outputModes: ["text/plain"],
        securityRequirements: [],
      },
    ],
    signatures: [],
  }
}

class TextRequestHandler extends DefaultRequestHandler {
  constructor(
    card: AgentCard,
    store: InMemoryTaskStore,
    private readonly executor: ReturnType<typeof makeExecutor>,
  ) {
    super(card, store, executor)
  }

  override async sendMessage(params: SendMessageRequest, context: ServerCallContext) {
    this.validateMessage(params)
    return super.sendMessage(params, context)
  }

  override sendMessageStream(params: SendMessageRequest, context: ServerCallContext) {
    this.validateMessage(params)
    return super.sendMessageStream(params, context)
  }

  private validateMessage(params: SendMessageRequest) {
    assertTextRequest(params)
    const taskId = params.message?.taskId
    if (taskId && this.executor.isRunning(taskId))
      throw new UnsupportedOperationError(
        "This task is still running. Wait for it to finish before sending a follow-up.",
      )
  }
}

function assertTextRequest(params: SendMessageRequest) {
  if (
    params.message?.parts.some(
      (part) =>
        part.content?.$case !== "text" ||
        (part.mediaType && part.mediaType.split(";")[0].trim().toLowerCase() !== "text/plain"),
    )
  )
    throw new ContentTypeNotSupportedError("OpenCode accepts text/plain parts only")
  if (
    params.configuration?.acceptedOutputModes.length &&
    !params.configuration.acceptedOutputModes.some((mode) => ["text/plain", "text/*", "*/*"].includes(mode))
  )
    throw new ContentTypeNotSupportedError("OpenCode produces text/plain output")
}

function makeExecutor(
  client: OpenCodeClient,
  directory: string,
): AgentExecutor & { isRunning(taskId: string): boolean; stop(): Promise<void> } {
  const sessions = new Map<string, string>()
  const busy = new Set<string>()
  const running = new Map<string, { abort: AbortController; done: Promise<void> }>()
  return {
    isRunning: (taskId) => running.has(taskId),
    execute(request, bus) {
      const { taskId, contextId, userMessage } = request
      const abort = new AbortController()
      const status = (state: TaskState) => ({ state, timestamp: new Date().toISOString(), message: undefined })
      const update = (state: TaskState) =>
        bus.publish(AgentEvent.statusUpdate({ taskId, contextId, status: status(state), metadata: undefined }))
      bus.publish(
        AgentEvent.task(
          request.task ?? {
            id: taskId,
            contextId,
            status: status(TaskState.TASK_STATE_SUBMITTED),
            artifacts: [],
            history: [userMessage],
            metadata: undefined,
          },
        ),
      )
      if (busy.has(contextId)) {
        update(TaskState.TASK_STATE_REJECTED)
        return Promise.resolve()
      }
      busy.add(contextId)
      update(TaskState.TASK_STATE_WORKING)
      const done = (async () => {
        const location = { directory }
        const sessionID = sessions.get(contextId) ?? (await client.session.create({ location })).id
        sessions.set(contextId, sessionID)
        const result = await executeNonInteractivePrompt({
          client,
          sessionID,
          location,
          message: userMessage.parts
            .map((part) => (part.content?.$case === "text" ? part.content.value : ""))
            .join("\n"),
          files: [],
          auto: false,
          standalone: false,
          signal: abort.signal,
        })
        if (abort.signal.aborted) return update(TaskState.TASK_STATE_CANCELED)
        if (!result || result.error) return update(TaskState.TASK_STATE_FAILED)
        const parts = result.messages.flatMap((message) =>
          message.type === "assistant"
            ? message.content.flatMap((part): Part[] =>
                part.type === "text"
                  ? [
                      {
                        content: { $case: "text", value: part.text },
                        mediaType: "text/plain",
                        filename: "",
                        metadata: undefined,
                      },
                    ]
                  : [],
              )
            : [],
        )
        if (parts.length) {
          bus.publish(
            AgentEvent.artifactUpdate({
              taskId,
              contextId,
              artifact: {
                artifactId: crypto.randomUUID(),
                name: "Result",
                description: "OpenCode's response",
                parts,
                extensions: [],
                metadata: undefined,
              },
              append: false,
              lastChunk: true,
              metadata: undefined,
            }),
          )
        }
        update(TaskState.TASK_STATE_COMPLETED)
      })()
        .catch(() => update(abort.signal.aborted ? TaskState.TASK_STATE_CANCELED : TaskState.TASK_STATE_FAILED))
        .finally(() => {
          running.delete(taskId)
          busy.delete(contextId)
        })
      running.set(taskId, { abort, done })
      return done
    },
    async cancelTask(taskId) {
      running.get(taskId)?.abort.abort()
    },
    async stop() {
      const tasks = [...running.values()]
      for (const task of tasks) task.abort.abort()
      await Promise.all(tasks.map((task) => task.done))
    },
  }
}

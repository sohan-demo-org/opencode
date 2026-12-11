export * as A2ATool from "./a2a.js"

import { A2A_PROTOCOL_VERSION, Role, TaskState, type Part } from "@a2a-js/sdk"
import {
  ClientFactory,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
  RestTransportFactory,
} from "@a2a-js/sdk/client"
import { TaskNotFoundError } from "@a2a-js/sdk/errors"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect, Schema } from "effect"
import { Config } from "../../config.js"
import { Flag } from "../../flag.js"
import { Permission } from "../../permission.js"
import { Session } from "../../session.js"
import { toolFailure } from "../runtime.js"

const name = "a2a_delegate"
const Continuation = Schema.Struct({
  url: Schema.String,
  contextId: Schema.String,
  taskId: Schema.String,
})
const decodeContinuation = Schema.decodeUnknownOption(Continuation)

const Output = Schema.Struct({
  contextId: Schema.String,
  taskId: Schema.String,
  state: Schema.String,
  text: Schema.String,
})

export const Plugin = {
  id: "opencode.tool.a2a",
  effect: Effect.fn("A2ATool.Plugin")(function* (ctx: Context) {
    if (!(yield* Flag.enabled("a2a"))) return
    const config = yield* Config.Service
    const permission = yield* Permission.Service
    const sessions = yield* Session.Service
    const agents = Config.latest(yield* config.entries(), "a2a")
    if (!agents || !Object.keys(agents).length) return

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          description:
            "Delegate a text task to a configured remote A2A agent. Follow-ups use the same remote conversation.",
          options: { codemode: false },
          input: Schema.Struct({
            agent: Schema.Literals(Object.keys(agents)).annotate({
              description: Object.entries(agents)
                .map(([id, agent]) => (agent.description ? `${id}: ${agent.description}` : id))
                .join("; "),
            }),
            message: Schema.NonEmptyString.annotate({ description: "Task or follow-up to send to the remote agent" }),
          }),
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const configured = Config.latest(yield* config.entries(), "a2a")
              const agent = configured && Object.hasOwn(configured, input.agent) ? configured[input.agent] : undefined
              if (!agent) return yield* Effect.fail(new Error(`A2A agent "${input.agent}" is no longer configured`))
              const url = agent.url
              yield* permission.assert({
                action: name,
                resources: [url],
                save: [url],
                ...Permission.invocation(context),
              })

              const history = yield* sessions.messages({
                sessionID: context.sessionID,
                order: "desc",
                type: "assistant",
              })
              const previous = history
                .flatMap((message) => (message.type === "assistant" ? message.content.toReversed() : []))
                .flatMap((part) => {
                  if (part.type !== "tool" || part.name !== name || part.state.status !== "completed") return []
                  const saved = decodeContinuation(part.state.metadata?.a2a)
                  return saved._tag === "Some" && saved.value.url === url ? [saved.value] : []
                })[0]
              const output = yield* Effect.tryPromise((signal) => delegate(url, input.message, previous, signal))
              return { output, metadata: { a2a: { url, contextId: output.contextId, taskId: output.taskId } } }
            }).pipe(Effect.mapError(toolFailure("A2A delegation failed"))),
        }),
      )
      .pipe(Effect.orDie)
  }),
}

async function delegate(
  url: string,
  text: string,
  previous: typeof Continuation.Type | undefined,
  signal: AbortSignal,
) {
  const origin = new URL(url).origin
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)])
  const fetchImpl = Object.assign(
    (resource: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const target = new URL(typeof resource === "string" || resource instanceof URL ? resource : resource.url)
      if (target.origin !== origin || target.username || target.password)
        throw new Error("The Agent Card interface must use the configured origin")
      return fetch(resource, { ...init, signal: deadline, redirect: "error" })
    },
    { preconnect: fetch.preconnect },
  )
  const resolver = new DefaultAgentCardResolver({ fetchImpl })
  const factory = new ClientFactory({
    cardResolver: resolver,
    transports: [new JsonRpcTransportFactory({ fetchImpl }), new RestTransportFactory({ fetchImpl })],
  })
  const card = await resolver.resolve(url, new URL(url).pathname === "/" ? undefined : "")
  const client = await factory.createFromAgentCard({
    ...card,
    supportedInterfaces: card.supportedInterfaces.filter((item) => item.protocolVersion === A2A_PROTOCOL_VERSION),
  })
  // Terminal tasks are immutable. Retain the context, but only attach follow-ups to a live task.
  const task = previous?.taskId
    ? await client
        .getTask({ id: previous.taskId, historyLength: 0, tenant: "" }, { signal: deadline })
        .catch((error) => {
          if (!(error instanceof TaskNotFoundError)) throw error
          return undefined
        })
    : undefined
  const state = task?.status?.state
  const taskId =
    state === TaskState.TASK_STATE_INPUT_REQUIRED ||
    state === TaskState.TASK_STATE_AUTH_REQUIRED ||
    state === TaskState.TASK_STATE_WORKING ||
    state === TaskState.TASK_STATE_SUBMITTED
      ? task?.id
      : undefined
  const result = await client.sendMessage(
    {
      message: {
        role: Role.ROLE_USER,
        messageId: crypto.randomUUID(),
        contextId: previous?.contextId ?? "",
        taskId: taskId ?? "",
        parts: [
          { content: { $case: "text", value: text }, mediaType: "text/plain", filename: "", metadata: undefined },
        ],
        extensions: [],
        referenceTaskIds: [],
        metadata: undefined,
      },
      configuration: {
        acceptedOutputModes: ["text/plain"],
        taskPushNotificationConfig: undefined,
        returnImmediately: false,
      },
      metadata: undefined,
      tenant: "",
    },
    { signal: deadline },
  )
  const outputText = (parts: Part[]) =>
    parts.flatMap((part) => (part.content?.$case === "text" ? [part.content.value] : [])).join("\n")
  if ("messageId" in result) {
    return {
      contextId: result.contextId || previous?.contextId || "",
      taskId: result.taskId || "",
      state: "message",
      text: outputText(result.parts),
    }
  }
  return {
    contextId: result.contextId,
    taskId: result.id,
    state: TaskState[result.status?.state ?? TaskState.TASK_STATE_UNSPECIFIED],
    text: outputText([
      ...result.artifacts.flatMap((artifact) => artifact.parts),
      ...(result.status?.message?.parts ?? []),
    ]),
  }
}

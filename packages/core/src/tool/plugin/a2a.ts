export * as A2ATool from "./a2a.js"

import {
  A2A_PROTOCOL_VERSION,
  Role,
  TaskState,
  type Message,
  type Part,
  type SendMessageRequest,
  type Task,
} from "@a2a-js/sdk"
import {
  ClientFactory,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
  RestTransportFactory,
} from "@a2a-js/sdk/client"
import { TaskNotFoundError } from "@a2a-js/sdk/errors"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Hash } from "@opencode/util/hash"
import { Effect, Schema } from "effect"
import { setTimeout } from "node:timers/promises"
import { Config } from "../../config.js"
import { Flag } from "../../flag.js"
import { Permission } from "../../permission.js"
import { Session } from "../../session.js"
import { canonicalJson } from "../../util/canonical-json.js"
import { toolFailure } from "../runtime.js"

const name = "a2a_delegate"
const maxWaitMs = 120_000
const Continuation = Schema.Struct({
  url: Schema.String,
  contextId: Schema.String,
  taskId: Schema.String,
  inputIdentities: Schema.optional(Schema.Array(Schema.String)),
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
            timeoutMs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxWaitMs }))).annotate(
              {
                description: "Maximum wait in milliseconds; defaults to 120000",
              },
            ),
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
              const { output, inputIdentities } = yield* Effect.tryPromise((signal) =>
                delegate(url, input.message, previous, input.timeoutMs ?? maxWaitMs, signal),
              )
              return {
                output,
                metadata: {
                  a2a: {
                    url,
                    contextId: output.contextId,
                    taskId: output.taskId,
                    ...(inputIdentities === undefined ? {} : { inputIdentities }),
                  },
                },
              }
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
  timeoutMs: number,
  signal: AbortSignal,
) {
  const origin = new URL(url).origin
  const timeout = AbortSignal.timeout(timeoutMs)
  const deadline = AbortSignal.any([signal, timeout])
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
    clientConfig: { polling: true },
  })
  const card = await resolver.resolve(url, new URL(url).pathname === "/" ? undefined : "")
  const client = await factory.createFromAgentCard({
    ...card,
    supportedInterfaces: card.supportedInterfaces.filter((item) => item.protocolVersion === A2A_PROTOCOL_VERSION),
  })
  // Terminal tasks are immutable. Retain the context, but only attach follow-ups to a live task.
  const options = { signal: deadline }
  const getTask = (id: string) => client.getTask({ id, historyLength: 0, tenant: "" }, options)
  const task = previous?.taskId
    ? await getTask(previous.taskId).catch((error) => {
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
  const request: SendMessageRequest = {
    message: {
      role: Role.ROLE_USER,
      messageId: crypto.randomUUID(),
      contextId: previous?.contextId ?? "",
      taskId: taskId ?? "",
      parts: [{ content: { $case: "text", value: text }, mediaType: "text/plain", filename: "", metadata: undefined }],
      extensions: [],
      referenceTaskIds: [],
      metadata: undefined,
    },
    configuration: {
      acceptedOutputModes: ["text/plain"],
      taskPushNotificationConfig: undefined,
      returnImmediately: !card.capabilities?.streaming,
    },
    metadata: undefined,
    tenant: "",
  }
  let latest: Task | undefined
  const answered = previous?.inputIdentities
  let sawNonInputRequired = false
  const shouldWait = (snapshot: Task) => {
    if (snapshot.status?.state !== TaskState.TASK_STATE_INPUT_REQUIRED) {
      sawNonInputRequired = true
      return isRunning(snapshot)
    }
    return (
      !sawNonInputRequired &&
      answered &&
      snapshot.id === taskId &&
      inputIdentities(snapshot)?.every((identity) => answered.includes(identity))
    )
  }
  try {
    if (card.capabilities?.streaming) {
      for await (const { payload } of client.sendMessageStream(request, options)) {
        if (!payload) continue
        if (payload.$case === "message")
          return { output: messageOutput(payload.value, previous?.contextId), inputIdentities: undefined }
        if (payload.$case === "task") latest = payload.value
        if (latest && payload.$case === "statusUpdate") latest = { ...latest, status: payload.value.status }
        if (latest && payload.$case === "artifactUpdate" && payload.value.artifact) {
          const artifact = payload.value.artifact
          const existing = latest.artifacts.find((item) => item.artifactId === artifact.artifactId)
          const merged =
            payload.value.append && existing ? { ...artifact, parts: [...existing.parts, ...artifact.parts] } : artifact
          latest = {
            ...latest,
            artifacts: existing
              ? latest.artifacts.map((item) => (item === existing ? merged : item))
              : [...latest.artifacts, merged],
          }
        }
        if (latest && !shouldWait(latest)) return taskOutput(latest)
      }
      if (!latest) throw new Error("The A2A stream returned no task or message")
    } else {
      const result = await client.sendMessage(request, options)
      if ("messageId" in result)
        return { output: messageOutput(result, previous?.contextId), inputIdentities: undefined }
      latest = result
    }
    while (shouldWait(latest)) {
      await setTimeout(500, undefined, options)
      latest = await getTask(latest.id)
    }
  } catch (error) {
    if (!latest || !timeout.aborted || signal.aborted) throw error
  }
  return taskOutput(latest)
}

function inputIdentities(task: Task) {
  const status = task.status
  if (status?.state !== TaskState.TASK_STATE_INPUT_REQUIRED) return
  const identities = task.artifacts.map((artifact) => {
    const content = artifact.parts.map(({ content }) =>
      content
        ? [content.$case, content.$case === "raw" ? content.value.toString("base64") : (content.value ?? null)]
        : null,
    )
    return `artifact:${Hash.sha256(canonicalJson([artifact.artifactId, content]))}`
  })
  if (status.message?.messageId) identities.push(`message:${status.message.messageId}`)
  else if (status.timestamp) identities.push(`timestamp:${status.timestamp}`)
  return identities.length ? identities : undefined
}

function isRunning(task: Task) {
  return task.status?.state === TaskState.TASK_STATE_SUBMITTED || task.status?.state === TaskState.TASK_STATE_WORKING
}

function outputText(parts: Part[]) {
  return parts.flatMap((part) => (part.content?.$case === "text" ? [part.content.value] : [])).join("\n")
}

function messageOutput(message: Message, contextId?: string) {
  return {
    contextId: message.contextId || contextId || "",
    taskId: message.taskId || "",
    state: "message",
    text: outputText(message.parts),
  }
}

function taskOutput(result: Task) {
  return {
    output: {
      contextId: result.contextId,
      taskId: result.id,
      state: TaskState[result.status?.state ?? TaskState.TASK_STATE_UNSPECIFIED],
      text: outputText([
        ...result.artifacts.flatMap((artifact) => artifact.parts),
        ...(result.status?.message?.parts ?? []),
      ]),
    },
    inputIdentities: inputIdentities(result),
  }
}

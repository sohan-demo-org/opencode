import { Role, TaskState } from "@a2a-js/sdk"
import { ClientFactory } from "@a2a-js/sdk/client"
import { expect, test } from "bun:test"
import path from "node:path"
import { codingFile, codingResult, codingTask, completion, startAgent, startProvider } from "./fixture/a2a"
import { tmpdir } from "./fixture/tmpdir"

const message = (text: string, links?: { contextId?: string; taskId?: string }) => ({
  role: "ROLE_USER",
  messageId: crypto.randomUUID(),
  parts: [{ text }],
  ...links,
})

const rpc = (url: string, method: string, params: object) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })

test("the official A2A client sends a coding task and receives its result", async () => {
  await using directory = await tmpdir()
  using provider = startProvider()
  await using agent = await startAgent(directory.path, provider)
  const client = await new ClientFactory().createFromUrl(agent.url)
  const result = await client.sendMessage({
    message: {
      role: Role.ROLE_USER,
      messageId: crypto.randomUUID(),
      contextId: "",
      taskId: "",
      parts: [
        { content: { $case: "text", value: codingTask }, mediaType: "text/plain", filename: "", metadata: undefined },
      ],
      extensions: [],
      referenceTaskIds: [],
      metadata: undefined,
    },
    configuration: undefined,
    metadata: undefined,
    tenant: "",
  })
  expect(result).toMatchObject({
    status: { state: TaskState.TASK_STATE_COMPLETED },
    artifacts: [{ parts: [{ content: { $case: "text", value: codingResult } }] }],
  })
  expect(await Bun.file(path.join(directory.path, "hello.py")).text()).toBe(codingFile)
})

test("serves v1.0 discovery, streaming, context follow-ups, lookup and cancellation", async () => {
  await using directory = await tmpdir()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  using provider = startProvider(async (messages) => {
    const last = JSON.stringify(messages.at(-1)?.content)
    if (last.includes("wait for cancellation")) {
      entered.resolve()
      await release.promise
    }
    return completion(
      messages.some((item) => JSON.stringify(item.content).includes("remember the test marker"))
        ? "I saw the test marker"
        : "No test marker",
    )
  })
  await using agent = await startAgent(directory.path, provider)
  const card = await (await fetch(new URL("/.well-known/agent-card.json", agent.url))).json()
  expect(card).toMatchObject({
    name: "OpenCode",
    capabilities: { streaming: true },
    supportedInterfaces: [{ url: agent.url, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
  })

  const stream = await rpc(agent.url, "SendStreamingMessage", { message: message("remember the test marker") })
  expect(stream.headers.get("content-type")).toContain("text/event-stream")
  const events = (await stream.text())
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)).result)
  const task = events[0].task
  expect(events.at(-1).statusUpdate.status.state).toBe("TASK_STATE_COMPLETED")
  const retrieved = await (await rpc(agent.url, "GetTask", { id: task.id })).json()
  expect(retrieved.result.artifacts[0].parts[0].text).toBe("I saw the test marker")
  const followup = await (
    await rpc(agent.url, "SendMessage", {
      message: message("What did I ask you to remember?", { contextId: task.contextId }),
    })
  ).json()
  expect(followup.result.task.contextId).toBe(task.contextId)
  expect(followup.result.task.id).not.toBe(task.id)
  expect(followup.result.task.artifacts[0].parts[0].text).toBe("I saw the test marker")

  const missing = await (await rpc(agent.url, "GetTask", { id: "missing" })).json()
  expect(missing.error.code).toBe(-32001)
  const pending = await (
    await rpc(agent.url, "SendMessage", {
      message: message("wait for cancellation"),
      configuration: { returnImmediately: true },
    })
  ).json()
  const id = pending.result.task.id
  try {
    await entered.promise
    const canceled = await (await rpc(agent.url, "CancelTask", { id })).json()
    expect(canceled.result.status.state).toBe("TASK_STATE_CANCELED")
  } finally {
    release.resolve()
  }
})

test("delegates from the model tool and reuses an open task, then continues its context", async () => {
  await using directory = await tmpdir()
  const sent: { contextId?: string; taskId?: string }[] = []
  using remote = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request, server) {
      if (request.method === "GET") {
        return Response.json({
          name: "Remote fixture",
          description: "Remote agent",
          version: "1.0.0",
          supportedInterfaces: [{ url: server.url.href, protocolVersion: "1.0", protocolBinding: "JSONRPC" }],
          capabilities: {},
          defaultInputModes: ["text/plain"],
          defaultOutputModes: ["text/plain"],
          skills: [],
        })
      }
      const body = (await request.json()) as { id: string; method: string; params: { message: (typeof sent)[number] } }
      if (body.method === "SendMessage") sent.push(body.params.message)
      const task = {
        id: sent.length > 2 ? "remote-task-2" : "remote-task",
        contextId: "remote-context",
        status: { state: sent.length === 1 ? "TASK_STATE_INPUT_REQUIRED" : "TASK_STATE_COMPLETED" },
      }
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: body.method === "GetTask" ? task : { task },
      })
    },
  })
  using provider = startProvider((messages) =>
    completion(
      messages.at(-1)?.role === "tool"
        ? "Delegated to remote"
        : { name: "a2a_delegate", arguments: { agent: "remote", message: "Continue the remote work" } },
    ),
  )
  await using agent = await startAgent(directory.path, provider, { remote: remote.url.href })
  const send = async (contextId?: string) => {
    const body = await (
      await rpc(agent.url, "SendMessage", {
        message: message("Delegate a task", { contextId }),
      })
    ).json()
    expect(body.result.task.status.state).toBe("TASK_STATE_COMPLETED")
    expect(body.result.task.artifacts[0].parts[0].text).toBe("Delegated to remote")
    return body.result.task.contextId as string
  }
  const contextId = await send()
  await send(contextId)
  await send(contextId)
  expect(sent).toHaveLength(3)
  expect(sent[0].contextId).toBeFalsy()
  expect(sent[0].taskId).toBeFalsy()
  expect(sent[1]).toMatchObject({ contextId: "remote-context", taskId: "remote-task" })
  expect(sent[2].contextId).toBe("remote-context")
  expect(sent[2].taskId).toBeFalsy()
})

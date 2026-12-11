import { Role, TaskState } from "@a2a-js/sdk"
import { ClientFactory } from "@a2a-js/sdk/client"
import { ServerAuth } from "@opencode/server/auth"
import { expect, test } from "bun:test"
import { Effect, Option } from "effect"
import path from "node:path"
import { serve } from "../../core/test/mcp/fixture/http"
import { codingFile, codingResult, codingTask, completion, spawnA2ACli, startAgent, startProvider } from "./fixture/a2a"
import { tmpdir } from "./fixture/tmpdir"

const message = (text: string, links?: { contextId?: string; taskId?: string }) => ({
  role: "ROLE_USER",
  messageId: crypto.randomUUID(),
  parts: [{ text }],
  ...links,
})

const rpc = (url: string, method: string, params: object, id = 1, authorization?: string) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0", ...(authorization ? { authorization } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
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

test("requires the configured server password for every A2A RPC", async () => {
  await using directory = await tmpdir()
  using provider = startProvider()
  const password = "fixture:password"
  await using agent = await startAgent(directory.path, provider, { password })
  for (const [method, params] of [
    ["SendMessage", { message: message("hello") }],
    ["SendStreamingMessage", { message: message("hello") }],
    ["GetTask", { id: "missing" }],
    ["CancelTask", { id: "missing" }],
  ] as const) {
    const response = await rpc(agent.url, method, params)
    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toMatch(/^Basic /)
    await response.text()
  }
  const cardResponse = await fetch(new URL("/.well-known/agent-card.json", agent.url))
  expect(cardResponse.status).toBe(200)
  expect(await cardResponse.json()).toMatchObject({
    securitySchemes: { basic: { httpAuthSecurityScheme: { scheme: "basic" } } },
    securityRequirements: [{ schemes: { basic: {} } }],
  })
  const invalid = await rpc(agent.url, "GetTask", { id: "missing" }, 1, `Basic ${btoa("opencode:wrong")}`)
  expect(invalid.status).toBe(401)
  await invalid.text()
  const credentials = `Basic ${btoa(`opencode:${password}`)}`
  const stream = await rpc(agent.url, "SendStreamingMessage", { message: message("hello") }, 1, credentials)
  expect(stream.status).toBe(200)
  expect(stream.headers.get("content-type")).toContain("text/event-stream")
  const events = await stream.text()
  expect(events).toContain("TASK_STATE_COMPLETED")
  const result = await rpc(agent.url, "GetTask", { id: "missing" }, 1, credentials)
  expect(result.status).toBe(200)
  expect(await result.json()).toMatchObject({ error: { code: -32001 } })
})

test.each([true, false])("enforces pairing policy for A2A RPCs (denied: %s)", async (denyPairing) => {
  await using directory = await tmpdir()
  using provider = startProvider()
  const password = "fixture:password"
  const token = ServerAuth.issueSession({ password: Option.some(password), username: "opencode" })
  expect(token).toBeDefined()
  await using agent = await startAgent(directory.path, provider, { password, denyPairing })
  const params = { message: message("hello") }
  const paired = await rpc(agent.url, "SendMessage", params, 1, `Basic ${btoa(`opencode:${token}`)}`)
  expect(paired.status).toBe(denyPairing ? 403 : 200)
  if (denyPairing) {
    expect(await paired.json()).toMatchObject({
      _tag: "ForbiddenError",
      message: "Blocked by configuration policy: remote access is turned off",
    })
    const local = await rpc(agent.url, "SendMessage", params, 1, `Basic ${btoa(`opencode:${password}`)}`)
    expect(local.status).toBe(200)
    expect(await local.json()).toMatchObject({ result: { task: { status: { state: "TASK_STATE_COMPLETED" } } } })
  } else {
    expect(await paired.json()).toMatchObject({ result: { task: { status: { state: "TASK_STATE_COMPLETED" } } } })
  }
})

test("serves v1.0 discovery, streaming, context follow-ups, lookup and cancellation without a password", async () => {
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
  expect(card.securitySchemes ?? {}).toEqual({})
  expect(card.securityRequirements ?? []).toEqual([])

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
  for (const part of [
    { raw: "aGVsbG8=", mediaType: "text/plain", filename: "input.txt" },
    { url: "https://example.com/input.txt", mediaType: "text/plain" },
    { data: { test: true }, mediaType: "application/json" },
    { text: "{}", mediaType: "application/json" },
  ]) {
    const unsupported = await (
      await rpc(agent.url, "SendMessage", { message: { ...message(""), parts: [part] } })
    ).json()
    expect(unsupported.error.code).toBe(-32005)
  }
  const pending = await (
    await rpc(agent.url, "SendMessage", {
      message: message("wait for cancellation"),
      configuration: { returnImmediately: true },
    })
  ).json()
  const id = pending.result.task.id
  try {
    await entered.promise
    const followup = await (
      await rpc(agent.url, "SendMessage", { message: message("Follow up while working", { taskId: id }) })
    ).json()
    expect(followup.error.code).toBe(-32004)
    const streamingFollowup = await rpc(
      agent.url,
      "SendStreamingMessage",
      { message: message("Stream follow-up while working", { taskId: id }) },
      0,
    )
    expect(await streamingFollowup.json()).toMatchObject({ id: 0, error: { code: -32004 } })
    const original = await (await rpc(agent.url, "GetTask", { id })).json()
    expect(original.result.status.state).toBe("TASK_STATE_WORKING")
    const canceled = await (await rpc(agent.url, "CancelTask", { id })).json()
    expect(canceled.result.status.state).toBe("TASK_STATE_CANCELED")
  } finally {
    release.resolve()
  }
})

test("concurrent A2A contexts settle their own MCP input forms", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const mcp = yield* serve({ era: "modern" })
        yield* Effect.promise(async () => {
          await using directory = await tmpdir()
          const both = Promise.withResolvers<void>()
          let toolCalls = 0
          using provider = startProvider(async (messages, request) => {
            if (messages.at(-1)?.role === "tool" || !request.tools?.length) return completion("Done")
            if (++toolCalls === 2) both.resolve()
            await both.promise
            return completion({ name: "fixture_ask", arguments: {} })
          })
          await using agent = await startAgent(directory.path, provider, { mcp: mcp.url })
          const sends = await Promise.all(
            ["First context", "Second context"].map(async (text) => {
              const response = await rpc(agent.url, "SendMessage", { message: message(text) })
              return (await response.json()).result.task
            }),
          )
          expect(sends[0].contextId).not.toBe(sends[1].contextId)
          expect(sends.map((task) => task.status.state)).toEqual(["TASK_STATE_FAILED", "TASK_STATE_FAILED"])
          expect(mcp.seen.calls.filter((name) => name === "ask").length).toBeGreaterThanOrEqual(2)
        })
      }),
    ),
  )
})

test.each([
  ["streaming", "echo"],
  ["polling", "echo"],
  ["streaming", "artifact-echo"],
  ["polling", "artifact-echo"],
  ["streaming", "repeated-artifact"],
  ["polling", "repeated-artifact"],
  ["streaming", "artifact"],
  ["polling", "artifact"],
  ["streaming", "message"],
  ["streaming", "repeated-message"],
  ["polling", "repeated-timestamp"],
])("keeps context across remote task states (%s, %s)", async (mode, question) => {
  await using directory = await tmpdir()
  const streaming = mode === "streaming"
  const sent: { contextId?: string; taskId?: string }[] = []
  const received: unknown[] = []
  const repeatedTimestamp = question === "repeated-timestamp"
  const repeatedArtifact = question === "repeated-artifact"
  const artifactOnly = question === "artifact-echo" || repeatedArtifact
  const inputRequired = {
    state: "TASK_STATE_INPUT_REQUIRED",
    timestamp: artifactOnly ? undefined : "2026-01-01T00:00:00Z",
    message: artifactOnly
      ? undefined
      : {
          role: "ROLE_AGENT",
          messageId: repeatedTimestamp ? undefined : "question",
          parts: [{ text: "What should I do?" }],
        },
  }
  const nextQuestion = question.startsWith("repeated") ? "What should I do?" : "Which file should I use?"
  const artifact = { artifactId: "next-question", parts: [{ text: nextQuestion }] }
  const nextStatus = {
    ...inputRequired,
    timestamp: "2026-01-01T00:00:01Z",
    message: {
      ...inputRequired.message,
      messageId: repeatedTimestamp ? undefined : "next-question",
      parts: [{ text: nextQuestion }],
    },
  }
  const echoedInput =
    repeatedTimestamp || artifactOnly ? inputRequired : { ...inputRequired, timestamp: nextStatus.timestamp }
  const working = { state: "TASK_STATE_WORKING" }
  const completed = {
    state: "TASK_STATE_COMPLETED",
    message: { role: "ROLE_AGENT", messageId: "result", parts: [{ text: "I used your answer." }] },
  }
  const progress = repeatedArtifact
    ? [working, echoedInput, completed]
    : artifactOnly
      ? [echoedInput, working, completed]
      : [working, completed]
  let followupPolls = 0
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
          capabilities: { streaming },
          defaultInputModes: ["text/plain"],
          defaultOutputModes: ["text/plain"],
          skills: [],
        })
      }
      const body = (await request.json()) as {
        id: string
        method: string
        params: { message: (typeof sent)[number] }
      }
      const lookup = body.method === "GetTask"
      const envelope = (result: object) => ({ jsonrpc: "2.0", id: body.id, result })
      if (lookup && sent.length === 3)
        return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32001, message: "Task expired" } })
      if (!lookup) sent.push(body.params.message)
      const task = {
        id: sent.length > 2 ? `remote-task-${sent.length - 1}` : "remote-task",
        contextId: "remote-context",
        status: sent.length === 1 ? inputRequired : sent.length === 2 ? echoedInput : completed,
        ...(artifactOnly && sent.length <= 2
          ? { artifacts: [{ artifactId: "original-question", parts: [{ text: "What should I do?" }] }] }
          : {}),
      }
      if (lookup) {
        if (sent.length === 2 && question === "artifact")
          return Response.json(
            envelope(followupPolls++ === 0 ? { ...task, artifacts: [artifact] } : { ...task, status: completed }),
          )
        if (sent.length === 2 && repeatedTimestamp)
          return Response.json(envelope({ ...task, status: followupPolls++ === 0 ? nextStatus : completed }))
        const next = !streaming && sent.length === 2 ? [echoedInput, ...progress][followupPolls++] : undefined
        const status = sent.length === 2 ? (next ?? completed) : task.status
        return Response.json(envelope({ ...task, status }))
      }
      if (!streaming) return Response.json(envelope({ task }))
      const events = [{ task }]
      const updates =
        sent.length === 2
          ? question === "artifact"
            ? [{ artifactUpdate: { taskId: task.id, contextId: task.contextId, artifact } }]
            : (question === "message" || question === "repeated-message" ? [nextStatus] : progress).map((status) => ({
                statusUpdate: { taskId: task.id, contextId: task.contextId, status },
              }))
          : []
      return new Response(
        [...events, ...updates].map((event) => `data: ${JSON.stringify(envelope(event))}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  using provider = startProvider((messages) => {
    const last = messages.at(-1)
    if (last?.role === "tool") {
      received.push(last.content)
      return completion("Delegated to remote")
    }
    return completion({ name: "a2a_delegate", arguments: { agent: "remote", message: "Continue the remote work" } })
  })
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
  expect(JSON.stringify(received[0])).toContain("What should I do?")
  if (question === "artifact-echo") {
    expect(sent[1]).toMatchObject({ contextId: "remote-context", taskId: "remote-task" })
    expect(JSON.stringify(received[1])).toContain("I used your answer.")
    return
  }
  if (question !== "echo") {
    expect(sent[1]).toMatchObject({ contextId: "remote-context", taskId: "remote-task" })
    expect(JSON.stringify(received[1])).toContain("TASK_STATE_INPUT_REQUIRED")
    expect(JSON.stringify(received[1])).toContain(nextQuestion)
    if (repeatedArtifact && !streaming) expect(followupPolls).toBe(3)
    return
  }
  expect(JSON.stringify(received[1])).toContain("I used your answer.")
  expect(JSON.stringify(received[1])).not.toContain("What should I do?")
  await send(contextId)
  await send(contextId)
  expect(sent).toHaveLength(4)
  expect(sent[0].contextId).toBeFalsy()
  expect(sent[0].taskId).toBeFalsy()
  expect(sent[1]).toMatchObject({ contextId: "remote-context", taskId: "remote-task" })
  expect(sent[2].contextId).toBe("remote-context")
  expect(sent[2].taskId).toBeFalsy()
  expect(sent[3].contextId).toBe("remote-context")
  expect(sent[3].taskId).toBeFalsy()
})

test.each([true, false])("keeps a timed-out remote task for follow-ups (streaming: %s)", async (streaming) => {
  await using directory = await tmpdir()
  const sent: { contextId?: string; taskId?: string }[] = []
  const received: unknown[] = []
  const working = { id: "slow-task", contextId: "slow-context", status: { state: "TASK_STATE_WORKING" } }
  const completed = {
    ...working,
    status: { state: "TASK_STATE_COMPLETED" },
    artifacts: [{ artifactId: "result", parts: [{ text: "Remote result" }] }],
  }
  let lookups = 0
  using remote = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      if (request.method === "GET") {
        return Response.json({
          name: "Slow agent",
          version: "1.0.0",
          supportedInterfaces: [{ url: server.url.href, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
          capabilities: { streaming },
          defaultInputModes: ["text/plain"],
          defaultOutputModes: ["text/plain"],
          skills: [],
        })
      }
      const body = (await request.json()) as {
        id: string
        method: string
        params: { message: (typeof sent)[number]; configuration?: { returnImmediately: boolean } }
      }
      const envelope = (result: object) => ({ jsonrpc: "2.0", id: body.id, result })
      if (body.method === "GetTask") {
        lookups++
        return Response.json(envelope(working))
      }
      sent.push(body.params.message)
      if (!streaming) {
        expect(body.method).toBe("SendMessage")
        expect(body.params.configuration?.returnImmediately).toBe(true)
        return Response.json(envelope({ task: sent.length === 1 ? working : completed }))
      }
      expect(body.method).toBe("SendStreamingMessage")
      const first = sent.length === 1
      return new Response(
        new ReadableStream({
          start(controller) {
            const emit = (event: object) =>
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(envelope(event))}\n\n`))
            emit({ task: working })
            if (first) return
            emit({
              artifactUpdate: { taskId: working.id, contextId: working.contextId, artifact: completed.artifacts[0] },
            })
            emit({ statusUpdate: { taskId: working.id, contextId: working.contextId, status: completed.status } })
            controller.close()
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  using provider = startProvider((messages) => {
    if (messages.at(-1)?.role === "tool") {
      received.push(messages.at(-1)?.content)
      return completion("Delegated")
    }
    return completion({ name: "a2a_delegate", arguments: { agent: "remote", message: "Work", timeoutMs: 1_100 } })
  })
  await using agent = await startAgent(directory.path, provider, { remote: remote.url.href })
  const send = async (contextId?: string) => {
    const response = await rpc(agent.url, "SendMessage", { message: message("Delegate", { contextId }) })
    const { result } = await response.json()
    expect(result.task.status.state).toBe("TASK_STATE_COMPLETED")
    return result.task.contextId as string
  }
  const context = await send()
  expect(lookups > 0).toBe(!streaming)
  await send(context)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toMatchObject({ contextId: working.contextId, taskId: working.id })
  expect(JSON.stringify(received[0])).toContain("TASK_STATE_WORKING")
  expect(JSON.stringify(received[1])).toContain("Remote result")
})

test("the disabled A2A command exits without starting a listener", async () => {
  await using directory = await tmpdir()
  using provider = startProvider()
  const { err, out, code } = await runDisabledCli(["a2a", "--port", "0"], directory.path, provider)
  expect(err + out).toContain("A2A is disabled.")
  expect(out).not.toContain("A2A listening")
  expect(code).toBe(1)
})

test("the disabled flag keeps a configured remote agent out of the model's tools", async () => {
  await using directory = await tmpdir()
  const toolLists: unknown[][] = []
  using provider = startProvider((_messages, request) => {
    if (request.tools?.length) toolLists.push(request.tools)
    return completion("Local model response")
  })
  const { out, code } = await runDisabledCli(["run", "--standalone", "List available tools"], directory.path, provider)
  expect(out).toContain("Local model response")
  expect(code).toBe(0)
  expect(toolLists.length).toBeGreaterThan(0)
  expect(toolLists.flat()).not.toContainEqual(
    expect.objectContaining({ function: expect.objectContaining({ name: "a2a_delegate" }) }),
  )
})

async function runDisabledCli(args: string[], directory: string, provider: ReturnType<typeof startProvider>) {
  const child = spawnA2ACli(args, directory, provider, {
    enabled: false,
    remote: provider.url.href,
    stderr: "pipe",
    signal: AbortSignal.timeout(25_000),
  })
  try {
    const [err, out, code] = await Promise.all([
      new Response(child.stderr).text(),
      new Response(child.stdout).text(),
      child.exited,
    ])
    return { err, out, code }
  } finally {
    child.kill()
    await child.exited
  }
}

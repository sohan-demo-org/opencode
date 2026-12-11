import path from "node:path"
import { fileURLToPath } from "node:url"
import { isolatedEnv } from "./environment"

export const codingTask = "Create hello.py with a greet function that returns hello from A2A."
export const codingResult = "Created hello.py with the greet function."
export const codingFile = 'def greet():\n    return "hello from A2A"\n'

type ChatMessage = { role: string; content: unknown }
type ChatRequest = { messages: ChatMessage[]; tools?: unknown[] }

export function startProvider(
  respond: (messages: ChatMessage[], request: ChatRequest) => Promise<Response> | Response = codingResponse,
) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/v1/chat/completions") return new Response(null, { status: 404 })
      const body = (await request.json()) as ChatRequest
      return respond(body.messages, body)
    },
  })
}

export function spawnA2ACli(
  args: readonly string[],
  directory: string,
  provider: ReturnType<typeof startProvider>,
  options: {
    remote?: string
    mcp?: string
    enabled?: boolean
    stderr?: "pipe" | "inherit"
    signal?: AbortSignal
    password?: string
    denyPairing?: boolean
  } = {},
) {
  return Bun.spawn([process.execPath, path.resolve(import.meta.dir, "../../src/index.ts"), ...args], {
    cwd: directory,
    env: isolatedEnv(directory, {
      BUN_OPTIONS: `--preload=${fileURLToPath(import.meta.resolve("@opentui/solid/preload"))}`,
      OPENCODE_PRINT_LOGS: "1",
      OPENCODE_PASSWORD: options.password,
      OPENCODE_SERVER_PASSWORD: undefined,
      OPENCODE_FLAGS: "-full_codemode",
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        experimental: { a2a: options.enabled ?? true },
        ...(options.denyPairing
          ? { policies: [{ action: "experimental.server.pair", resource: "*", effect: "deny" }] }
          : {}),
        model: "fixture/chat",
        providers: {
          fixture: {
            name: "A2A fixture",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { apiKey: "test", baseURL: new URL("/v1", provider.url).href },
            models: { chat: { capabilities: { tools: true } } },
          },
        },
        permissions: [
          { action: "edit", resource: "*", effect: "allow" },
          { action: "a2a_delegate", resource: "*", effect: "allow" },
          ...(options.mcp ? [{ action: "fixture_ask", resource: "*", effect: "allow" }] : []),
        ],
        ...(options.mcp ? { mcp: { fixture: { type: "remote", url: options.mcp, oauth: false } } } : {}),
        ...(options.remote ? { a2a: { remote: { url: options.remote } } } : {}),
      }),
    }),
    stdout: "pipe",
    stderr: options.stderr ?? "inherit",
    stdin: "ignore",
    signal: options.signal,
  })
}

export async function startAgent(
  directory: string,
  provider: ReturnType<typeof startProvider>,
  options: { port?: number; remote?: string; mcp?: string; password?: string; denyPairing?: boolean } = {},
) {
  const child = spawnA2ACli(["a2a", "--port", String(options.port ?? 0)], directory, provider, options)
  try {
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      const url = chunk.match(/A2A listening on (http:\/\/127\.0\.0\.1:\d+\/)/)?.[1]
      if (url) {
        return {
          url,
          exited: child.exited,
          async [Symbol.asyncDispose]() {
            child.kill()
            await child.exited
          },
        }
      }
    }
    throw new Error(`A2A exited before readiness (${await child.exited})`)
  } catch (error) {
    child.kill()
    await child.exited
    throw error
  }
}

export function completion(result: string | { name: string; arguments: object }) {
  const tool = typeof result !== "string"
  const chunk = (delta: object, finish_reason: string | null) =>
    `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "chat", choices: [{ index: 0, delta, finish_reason }] })}\n\n`
  return new Response(
    chunk({ role: "assistant" }, null) +
      chunk(
        tool
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: "fixture_tool",
                  type: "function",
                  function: { name: result.name, arguments: JSON.stringify(result.arguments) },
                },
              ],
            }
          : { content: result },
        null,
      ) +
      chunk({}, tool ? "tool_calls" : "stop") +
      "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  )
}

export function codingResponse(messages: ChatMessage[]) {
  const last = messages.at(-1)
  if (last?.role === "tool") return completion(codingResult)
  if (last?.role === "user" && JSON.stringify(last.content).includes(codingTask))
    return completion({ name: "write", arguments: { path: "hello.py", content: codingFile } })
  return completion("A2A fixture response")
}

if (import.meta.main) {
  const directory = process.argv[2]
  if (!directory) throw new Error("Pass an isolated workspace as the first argument")
  using provider = startProvider()
  await using agent = await startAgent(directory, provider, {
    port: Number(process.argv[3] ?? 0),
    password: process.env.OPENCODE_PASSWORD ?? process.env.OPENCODE_SERVER_PASSWORD,
  })
  console.log(`A2A fixture: ${agent.url}`)
  process.on("SIGINT", () => process.exit())
  await agent.exited
}

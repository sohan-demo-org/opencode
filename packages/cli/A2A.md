# Agent2Agent v1.0

Start the agent from the project you want it to work in:

```sh
opencode a2a --port 4097
curl http://127.0.0.1:4097/.well-known/agent-card.json
```

The listener binds to IPv4 loopback and trusts local processes. It accepts text over JSON-RPC 2.0 and supports blocking and immediate sends, SSE streams, task lookup, and cancellation. OpenCode uses the project's model and permission configuration; it rejects requests for interactive tool approval. To connect from another machine, put an authenticated TLS proxy in front, forward a loopback `Host` header, and advertise the proxy's RPC URL with `--url`. Do not expose it without authentication.

Send follow-up requests with the returned `contextId` to continue the same OpenCode session. Terminal tasks cannot be changed, so a follow-up creates a new task inside that context. Agent Card capabilities and task/context IDs are served by the current listener; its A2A task registry is not retained across restarts.

## Delegate to another agent

Configure named agent origins or direct Agent Card URLs in `opencode.json`:

```json
{
  "a2a": {
    "reviewer": {
      "url": "http://127.0.0.1:4098",
      "description": "Reviews proposed code changes"
    }
  }
}
```

Ask OpenCode to delegate to the named agent. The `a2a_delegate` tool sends text using JSON-RPC or HTTP+JSON, and the remote interface must use the same origin as its Agent Card. Only configure agents you trust to receive task details. The tool applies the project's `a2a_delegate` permission using the configured URL as its resource. Follow-ups from the same OpenCode session reuse the remote context and, when the task is still open, the remote task ID.

## Verify interoperability

From `packages/cli`, run `bun test test/a2a.test.ts` for the wire lifecycle and model-driven delegation tests. Run the Python SDK coding test against an isolated fixture without a model API key:

```sh
workspace="$(mktemp -d)"
bun run test/fixture/a2a.ts "$workspace" 4097
# In another terminal, use the workspace path from above.
uv run --script test/fixture/a2a-client.py http://127.0.0.1:4097 "$workspace"
```

The same fixture can be targeted by the [A2A TCK](https://github.com/a2aproject/a2a-tck) with `uv run ./run_tck.py --sut-host http://127.0.0.1:4097 --transport jsonrpc`. Its generated-SUT scenarios for exact artifact content, non-text artifacts, and taskless Message responses are not all behaviors of this text-only coding agent.

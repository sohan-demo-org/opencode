# Agent2Agent v1.0

Start the agent from the project you want it to work in:

```sh
OPENCODE_FLAGS=a2a opencode a2a --port 4097
curl http://127.0.0.1:4097/.well-known/agent-card.json
```

The `a2a` flag gates both the listener and delegation tool. It's enabled by default in local and dev builds; releases can enable it with `OPENCODE_FLAGS=a2a` or `"experimental": { "a2a": true }` in `opencode.json`.

The listener binds to IPv4 loopback. It accepts text over JSON-RPC 2.0 and supports blocking and immediate sends, SSE streams, task lookup, and cancellation. OpenCode uses the project's model and permission configuration; it rejects requests for interactive tool approval. To connect from another machine, put an authenticated TLS proxy in front, forward a loopback `Host` header, and advertise the proxy's RPC URL with `--url`. Do not expose it without authentication.

With `OPENCODE_PASSWORD` (or the legacy `OPENCODE_SERVER_PASSWORD`) set, every A2A RPC requires HTTP Basic authentication with username `opencode` and the configured password. Paired session tokens are accepted only when the server's `experimental.server.pair` policy allows remote access. The public Agent Card advertises Basic authentication without requiring credentials for discovery. Without a configured password, local RPCs remain unauthenticated.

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

Ask OpenCode to delegate to the named agent. The `a2a_delegate` tool sends text using JSON-RPC or HTTP+JSON, and the remote interface must use the same origin as its Agent Card. Only configure agents you trust to receive task details. The tool applies the project's `a2a_delegate` permission using the configured URL as its resource. It waits up to 120 seconds by default (or less if given `timeoutMs`), then returns the latest known status and IDs if the agent has accepted the task. Follow-ups from the same OpenCode session reuse the remote context and, when the task is still open, the remote task ID.

## Verify interoperability

From `packages/cli`, run `bun test test/a2a.test.ts` for the wire lifecycle and model-driven delegation tests. Run the Python SDK coding test against an isolated fixture without a model API key:

```sh
workspace="$(mktemp -d)"
bun run test/fixture/a2a.ts "$workspace" 4097
# In another terminal, use the workspace path from above.
uv run --script test/fixture/a2a-client.py http://127.0.0.1:4097 "$workspace"
```

To exercise Basic authentication, set the same `OPENCODE_PASSWORD` for the fixture server and Python client. For the [A2A TCK](https://github.com/a2aproject/a2a-tck), run the fixture without a password and use `uv run ./run_tck.py --sut-host http://127.0.0.1:4097 --transport jsonrpc`. The following cases exercise scripted [TCK scenarios](https://github.com/a2aproject/a2a-tck/blob/5e6f37c2d38eb3d7684686243c34d365c83df49b/scenarios/core_operations.feature), not additional requirements on OpenCode:

| TCK case | [A2A v1.0.0](https://github.com/a2aproject/A2A/blob/v1.0.0/docs/specification.md) verdict |
| --- | --- |
| Text artifact | §§4.1.6–4.1.7 require an artifact ID and parts with one content variant each, not the literal text `Generated text content`. |
| File artifact | A raw-byte part is allowed, not required (§4.1.6); the test expects a scripted `output.txt`. |
| File URL artifact | A URL reference is an optional part representation (§4.1.6); the test expects a scripted file URL and filename. |
| Data artifact | A structured data part is allowed, not required (§4.1.6); the test expects a scripted JSON value. |
| Direct Message | A direct Message is optional; §3.1.1 allows a Task response instead. §4.1.4 applies when a Message is sent. |

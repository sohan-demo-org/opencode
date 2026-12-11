# /// script
# requires-python = ">=3.11"
# dependencies = ["a2a-sdk==1.4.1"]
# ///

import asyncio
import os
import sys
from pathlib import Path
from uuid import uuid4

import httpx
from a2a import types
from a2a.client import A2ACardResolver, ClientConfig, ClientFactory


async def main(url: str, workspace: Path) -> None:
    async with httpx.AsyncClient(timeout=30) as discovery:
        card = await A2ACardResolver(discovery, url).get_agent_card()
    password = os.environ.get("OPENCODE_PASSWORD", os.environ.get("OPENCODE_SERVER_PASSWORD"))
    auth = httpx.BasicAuth("opencode", password) if password else None
    async with httpx.AsyncClient(timeout=30, auth=auth) as http:
        assert card.name == "OpenCode"
        assert card.supported_interfaces[0].protocol_version == "1.0"
        print(f"Discovered {card.name}, A2A {card.supported_interfaces[0].protocol_version}")
        client = ClientFactory(ClientConfig(httpx_client=http, supported_protocol_bindings=["JSONRPC"])).create(card)
        task_id, artifact = "", ""
        async for event in client.send_message(
            types.SendMessageRequest(
                message=types.Message(
                    role=types.Role.ROLE_USER,
                    message_id=str(uuid4()),
                    parts=[types.Part(text="Create hello.py with a greet function that returns hello from A2A.")],
                )
            )
        ):
            kind = event.WhichOneof("payload")
            if kind == "task":
                task_id = event.task.id
            elif kind == "artifact_update":
                artifact += "".join(part.text for part in event.artifact_update.artifact.parts)
            print(f"Received {kind}")
        assert task_id
        task = await client.get_task(types.GetTaskRequest(id=task_id))
        assert task.status.state == types.TaskState.TASK_STATE_COMPLETED, task
        assert artifact == "Created hello.py with the greet function.", artifact
        assert (workspace / "hello.py").read_text() == 'def greet():\n    return "hello from A2A"\n'
        print(f"Task {task_id} completed: {artifact} Verified workspace file contents.")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], Path(sys.argv[2])))

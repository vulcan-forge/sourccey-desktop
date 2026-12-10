# App tools, API and MCP

Open **Settings → Robot connections → Agent access**. New tokens default to
`workspace:control`; choose `robots:read` explicitly for inspection only. The desktop
service binds to loopback and credentials remain workspace-scoped. Full tool access
does not grant token administration or pairing privileges. Existing reader tokens
retain their permissions. Revoke tokens from Robot connections.

Use the API address shown in that dialog:

- `GET /api/v1/tools` returns the authorized, current tool catalog and JSON schemas.
- `POST /api/v1/tools/call` accepts `{"name":"list_packages","arguments":{}}`.
- `POST /mcp` provides the same tools via MCP Streamable HTTP.

Send the token as `Authorization: Bearer <token>`. Keep it out of URLs and source
control. Browser cross-origin access is not enabled. A normal dev tunnel previews
the UI; it does not expose the native service or Tauri IPC.

Built-in chat uses the same dispatcher. Tools cover robot discovery/connection,
capabilities, observations, cameras, action/event history, bounded movement, joint
steps, release and stop. LeRobot adds teleop, replay and policy tools only when its
runtime is installed; execution rechecks package availability. Observations and
manual robot control do not require LeRobot.

Native app tools include package catalog/progress, LeRobot installation/repair/
removal, reviewed model previews and downloads, cancellation/retry/removal, SLAM
connection and map APIs, model connection inspection/default/refresh/disconnect,
installed local model connection, opening app panels, and signed desktop update
check/download/install. LLM connections currently accept installed local Ollama
models only; hosted and subscription providers are disabled. Tools never retrieve
stored credentials. Package/AI/update operations require the
actual native workspace, not a separately created bridge workspace.

Robot Harness is built into Desktop and advertised through the same authenticated catalog. See [the helper workflow](robot-harness.md). Its camera capture/annotations and SLAM route previews never dispatch motion. MCP initialization and built-in model prompts describe the workflow. SLAM connects to an existing local service;
its fixed API allowlist covers map context, evidence, objects, rooms and movement
proposals. A proposal is not actuation. No generic shell, filesystem or arbitrary
URL tool is exposed. Native installers and signed updates retain the UI's guards.
Update installation restarts the app; an installation request is not completion.

Camera requests return MCP image content or provider-native image parts. Only the
selected local model receives requested frames. Nonvision local models receive an
explicit limitation. Tool traces keep image metadata without camera bytes. No
persistent audit recorder or robot-side transcript store is added.

Robot execution still requires current capabilities, fresh observations, action
acceptance and the correct host owner. Dispatch/queued acknowledgements never
prove physical completion. Validate outcomes with observations and events.

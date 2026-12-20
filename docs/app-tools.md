# App tools, API and MCP

Open **Settings → Robot connections → Agent access**. The UI defaults to
`robots:read` and offers setup templates for Gemini CLI and Grok Build.
Choose `workspace:control` only for a trusted controller. The desktop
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
opening app panels, and signed desktop update check/download/install.
The built-in Codex and Claude Code sessions have a narrower read-only tool list. Tools never retrieve
stored credentials. Package/AI/update operations require the
actual native workspace, not a separately created bridge workspace.

Robot Harness is built into Desktop and advertised through the same authenticated catalog. See [the helper workflow](robot-harness.md). Its camera capture/annotations and SLAM route previews never dispatch motion. MCP initialization and built-in model prompts describe the workflow. SLAM connects to an existing local service;
its fixed API allowlist covers map context, evidence, objects, rooms and movement
proposals. A proposal is not actuation. No generic shell, filesystem or arbitrary
URL tool is exposed. Native installers and signed updates retain the UI's guards.
Update installation restarts the app; an installation request is not completion.

### Teleoperator

Use an authorized external MCP client for camera control. The desktop's built-in
chat tools do not include camera control. Robot calls follow the existing account
and metering checks. The local Stop buttons remain available independently.

For a hardware-free check, run `uv run scripts/test/test-teleop-slam.py --watch`
from the desktop checkout with the sibling `sourccey-slam` release binary built.
The test uses scripted movement and simulated LiDAR. It makes no Astra calls.

Use `open_workspace_panel` with `{"panel":"teleoperator"}` after connecting and
selecting a desktop LAN robot. The panel opens with camera capture off. The
operator connects GPT-6.3 Astra, previews a camera, chooses wheel gestures and
optional recording, then selects and confirms **Allow agent start**. Keep the
app in focus. A fresh local grant is required for each session.

The following tools take `{"robot_id":"<connected LAN robot id>"}`.

| Tool | Access | Effect |
| --- | --- | --- |
| `get_camera_teleop` | Read | Returns model, connection, awaitingAgent, recording choice, running state, last action, frame count and save status. |
| `start_camera_teleop` | Control | Consumes the local grant and starts inference on new camera frames. |
| `stop_camera_teleop` | Control | Disarms, cancels pending predictions and starts local export when recording. Poll until saving is false. |

The desktop uses only `gpt-6.3-astra` for camera predictions. An agent can
coordinate a session without receiving its images or providing an API key.
Use `stop_robot` for a host stop. See [camera teleoperation](../README.md#camera-teleoperation)
for movement limits, data handling and recording.

### Robot-mounted cameras

Camera requests return MCP image content or provider-native image parts. Only the
selected local model receives requested frames. Nonvision local models receive an
explicit limitation. Tool traces keep image metadata without camera bytes. No
persistent audit recorder or robot-side transcript store is added.

Robot execution still requires current capabilities, fresh observations, action
acceptance and the correct host owner. Dispatch/queued acknowledgements never
prove physical completion. Validate outcomes with observations and events.

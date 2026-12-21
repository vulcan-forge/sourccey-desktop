# App tools, API and MCP

## Connected Studio agents

Connect an agent in **Agents**, select a robot and ask in chat. **Tools → Robot tools** defaults on for a connected robot and remembers your choice for the conversation. No MCP file, API key for Studio tools, or manual token setup is required. Provider authentication and usage limits apply. Desktop chat with its selected native LAN robot does not require a Vulcan account or spend Vulcan tasks. Remote and external clients keep their account and task checks. Desktop must approve each web or phone request.

Codex and Claude Code get a temporary Studio MCP connection. The token expires at the end of the turn and permits at most 12 calls. Direct sensor reads are restricted to the selected Desktop robot. Grok Build, Antigravity and local models use structured requests interpreted by Studio. These connectors receive no workspace bearer token. The web client handles requests against its own selection. Tools depend on installed versions and model support for structured replies.

Try “Open the arm controls”, “Set Step to 50”, “Show the left wrist camera”, or “Prepare a reset of both arms at 10 units per second”. A requested move appears beside chat for operator review. **Run once** approves that request for the current selection. Approval expires after 30 seconds or when the window loses focus. A request is never confirmation of physical motion. Check fresh telemetry. A new turn can use the previous tool result as context. Camera frames stay in the tool result unless a native vision tool is used.

### Reviewing activity

For a timed drive, ask “Move forward for 1 second please”. Check the target robot, speed, direction and duration. Studio opens Controls for review. Start the robot and enable manual controls before authorizing movement. **Submitted** records the command response. Check live feedback to confirm actual motion.

Use **Search chat and activity** to find a tool name, parameter, status or public summary in this conversation. Expand the row to inspect it. Search runs in memory. Studio excludes activity rows from the ordinary message history sent to the model. The last applicable tool response can inform the next request. Web replies relay bounded tool names and outcomes plus available public Codex summaries. Native result payloads stay on Desktop. The relay processes the approved conversation under its normal job retention rules.

- [Codex CLI](https://developers.openai.com/codex/noninteractive) uses the official client’s login. The [CLI event schema](https://github.com/openai/codex/blob/main/codex-rs/exec/src/exec_events.rs) identifies public reasoning summaries. Their availability varies. Studio does not request or display raw reasoning.
- [Claude Code](https://code.claude.com/docs/en/legal-and-compliance) uses separately billed Anthropic API access. Studio ignores thinking blocks.
- [Grok Build](https://cursor.com/blog/typescript-sdk) uses the official SDK. [Antigravity](https://antigravity.google/docs/faq/) uses the unmodified headless CLI. Studio uses their final answers and Studio actions. Use your own eligible account. Do not pool or resell subscription access.
- Local model servers return the final message. Review the specific model license and server configuration before deployment.

Connected chat has no authority to manage credentials, install software, start motors over SSH or grant itself extra permissions. The manual MCP setup below is for independent external clients.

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
Built-in agent sessions have a scoped tool catalog and can propose motion for review. Tools never retrieve
stored credentials. Package/AI/update operations require the
actual native workspace, not a separately created bridge workspace.

Robot Harness is built into Desktop and advertised through the same authenticated catalog. See [the helper workflow](robot-harness.md). Its camera capture/annotations and SLAM route previews never dispatch motion. MCP initialization and built-in model prompts describe the workflow. SLAM connects to an existing local service;
its fixed API allowlist covers map context, evidence, objects, rooms and movement
proposals. A proposal is not actuation. No generic shell, filesystem or arbitrary
URL tool is exposed. Native installers and signed updates retain the UI's guards.
Update installation restarts the app; an installation request is not completion.

### Teleoperator

Manual teleoperation works without an AI connection. To delegate AI gesture
control, use an authorized external MCP client. The desktop's built-in
chat tools do not include camera control. Robot calls follow the existing account
and metering checks. The local Stop buttons remain available independently.

For a hardware-free check, run `uv run scripts/test/test-teleop-slam.py --watch`
from the desktop checkout with the sibling `sourccey-slam` release binary built.
The test uses scripted movement and simulated LiDAR. It makes no Astra calls.

Use `open_workspace_panel` with `{"panel":"teleoperator"}` after connecting and
selecting a desktop LAN robot. The panel opens in **Manual** mode with capture
off. For delegated gestures, the operator selects **AI gestures**, connects
GPT-6.3 Astra, previews a camera, chooses wheel gestures and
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


## Live Studio tabs

With a robot connected, ask a chat agent to “Make a tab called Inspection with both arm panels, front left camera, battery and a button to open QA.” Tabs are local to the open Studio session. Reusing the title replaces that robot’s tab. Close it with ×.

An authorized control client can request the same layout with `set_studio_tab`. Use the selected robot’s exact ID. A queued request does not confirm display. The web request expires after eight seconds. During manual control a tab can appear in the background.

```json
{
  "robot_id": "selected-robot-id",
  "layout": {
    "title": "Inspection",
    "widgets": [
      {"type": "left_arm"},
      {"type": "right_arm"},
      {"type": "camera", "source": "front_left", "wide": true},
      {"type": "battery"},
      {"type": "button", "source": "qa", "label": "Open QA"}
    ]
  }
}
```

Each tab accepts a title up to 36 characters and one to eight widgets. The six latest tabs per robot are retained in memory. Label text is limited to 150 characters. Use `wide` for a full row.

- Live widgets include `battery`, `status`, `left_arm`, `right_arm`, `lidar` and `activity`.
- A `camera` uses `front_left`, `front_right`, `front_bottom`, `wrist_left` or `wrist_right` as its source.
- A `button` navigates to `drive`, `status`, `settings`, `images`, `qa` or `calibration`.
- A `note` or `check` requires a label. Checkmarks reset when the tab unmounts.

Layouts cannot run scripts, load external URLs, change permissions, start the robot or issue movement commands. Existing authenticated tools retain their own access checks.

## Operate a live Studio window

For a trusted external agent, select **Settings → Robot connections → Agent access** and use a workspace control token. Set `VULCAN_MCP_URL` to the workspace endpoint ending in `/mcp` and `VULCAN_AGENT_TOKEN_FILE` to a private file containing the token. Keep the token out of prompts and shell history. Use the same token and endpoint in your MCP client. From this checkout with Node 22 or newer, try the following commands.

```sh
node scripts/studio.mjs list
node scripts/studio.mjs call discover_robots
node scripts/studio.mjs describe studio_controls
node scripts/studio.mjs ui ROBOT_ID inspect
node scripts/studio.mjs ui ROBOT_ID open_arms
node scripts/studio.mjs ui ROBOT_ID set_step step=10
node scripts/studio.mjs ui ROBOT_ID preview side=left joint=wrist_flex target=20
```

Replace ROBOT_ID with the exact discovered id. The example prepares a draft. For any other tool, use `call TOOL field=value` or `call TOOL -` with a JSON object on stdin. MCP and HTTP use the same catalog. For example, send `{"name":"studio_controls","arguments":{"robot_id":"ROBOT_ID","action":"inspect"}}` to `POST /api/v1/tools/call` with bearer authentication.

| Task | Tool or action |
| --- | --- |
| Read live data | `get_robot_observations`, `get_robot_camera`, `get_robot_logs` |
| Navigate | `panel panel=status`, `camera camera=front_left`, `lidar range=2`, `clear_logs` (local view only) |
| Manage dashboards | `set_studio_tab` tool, then `focus_tab` or `close_tab` with the exact title |
| Set drive speed | `speed speed=medium` with Controls open |
| Request physical motion | `target` with side, joint and target, or `reset_arms` with optional step in units per second |
| Cancel the current arm stream | `cancel_arm` then verify feedback. For a robot stop use `stop_robot`. |

Select the connected robot in an updated Studio window. Web also requires the updated relay. Before moving equipment, obtain explicit authorization, ensure the workspace is clear and check `inspect` for open, enabled arms and live feedback. Reset uses the robot's saved pose and moves both grippers. A requested action only acknowledges submission. Verify the result with `inspect` and fresh observations. After a timeout inspect the robot before considering another action. Commands are never queued for a future connection.

The live tool cannot grant permissions, pair a device, bypass a locked control or read secrets. The available catalog depends on the client, installed packages and permissions. Use read-only tokens for monitoring.

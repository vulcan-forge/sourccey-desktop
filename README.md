# Sourccey Vulcan Desktop

A desktop workspace for discovering robots and chatting with an LLM. The opening
screen matches the Sourccey web app: **Discover robots**, AI connections in the
sidebar, and chat once a provider is connected. The sidebar contains **LLMs**, **Robots**,
and **Settings** at the bottom. LLM setup starts with **Local**. Navigation starts closed at every
window size; use the menu button to open it. The robot drawer starts closed too. No account, robot runtime download,
or setup wizard is required to open the workspace.

The app is desktop-only (Windows, macOS, Linux). Robot hosting, touchscreen UI,
Wi-Fi/hotspot management, device provisioning, and kiosk installers have been removed.
Your operating system manages networking.

## Development

Install Git, Bun, a Node.js version supported by `package.json`, Rust, and the
platform's Tauri build prerequisites. Python is needed only for the developer
setup helper; uv and the LeRobot runtime are optional packages.

```sh
bun run setup:check
bun install --frozen-lockfile
python3 setup/desktop/setup_dev.py --use-https
bun tauri dev
```

Setup prepares the desktop shell by default. It validates platform build tools,
installs frontend dependencies, and creates `.env` from `.env.example` if missing.
It does not fetch robot submodules or install ML dependencies. Add
`--with-lerobot` for robotics development or `--with-dataset-sync` for that optional
private integration. Add `--launch` to start the app after successful setup.

`bun run dev` previews the frontend. Native IPC, LAN discovery, and package
installation require Tauri. The packaged app is a static frontend and native Rust
executable; there is no Node.js server to install or launch.

Use `bun tauri dev --no-watch` for a desktop smoke test on Linux hosts with low
inotify limits. The UI still hot reloads; Rust changes require restarting Tauri.
To reuse a frontend already running on another port, set its exact address:

```sh
bun tauri dev --no-watch --config '{"build":{"beforeDevCommand":"","devUrl":"http://127.0.0.1:3030"}}'
```

## Connections and discovery

The Rust process embeds the web app's AI adapters and robot registry. It starts a
private loopback relay on an available port and keeps workspace credentials in
process memory. The frontend uses Tauri IPC for API calls. WebSocket connections
use an authenticated loopback endpoint. No cloud account or external relay is
required to open the app.

AI connections support OpenRouter, local Ollama, Grok, Gemini, and the installed
official Claude Code client. OpenRouter uses the customer's API key and account
billing. Its model list respects account preferences and includes text models
that advertise tool support; camera images are forwarded only to models advertising
image input. Connecting checks the model catalog without generating text. Keys stay in
Rust memory and must be reconnected after restarting. Local Ollama must already
be running with a compatible installed model; connecting never silently installs
one. Chat works independently of a robot. Conversations currently last for the
open app session.

For a Claude subscription, install the official, unmodified
[Claude Code client](https://code.claude.com/docs/en/setup), sign in with
`claude auth login`, then choose **Claude Code** in AI connections. Sourccey
checks `claude auth status` and uses that client's account-default model; plan
limits and model access are enforced by the client. API-key and exported-token
authentication are rejected for this connection. Sourccey never reads Claude
credential files or handles its sign-in tokens. Disconnect removes the workspace
connection and leaves the official client's sign-in intact.

Claude Code runs with built-in filesystem/shell tools disabled, hooks disabled,
only Vulcan's explicitly configured MCP server, and session persistence disabled.
Robot access uses a per-response token, limited to 12 tool calls and revoked on
completion or cancellation. The client is stopped on timeout/cancellation. Each
response has an eight-turn and 350-second limit. No CLI is installed automatically.
The integration follows the client's
[published embedding and authentication conditions](https://code.claude.com/docs/en/legal-and-compliance).
ChatGPT subscription access remains unavailable until an approved Sign in with
ChatGPT integration is configured for this private app.

No Sourccey audit recorder, chat database, or cloud transcript upload is enabled.
Provider and official-client data handling remains subject to their own settings
and policies.

**Discover robots** scans the desktop LAN using the existing Sourccey discovery
protocol and combines observations with paired bridges. No LeRobot installation
is needed for discovery. The robot drawer follows the Inkling 2 Mini workspace pattern in Vulcan colors:
**Drive** and **Status** are the main views. A separate, collapsed **Packages**
section contains LeRobot, with teleop, replay, and AI policy controls shown only
when that package is installed. Camera previews, LiDAR, all reported joint/base
state, sensor payloads, and separate Actions/Events histories work without LeRobot.
Driver previews start paused. Native observation polling continues while the drawer
is closed, so freshness and execution logs remain current.

Connecting a robot verifies both its advertised command and observation sockets.
A small embedded Python worker speaks the Sourccey wire protocol directly; it uses
only pyzmq and protobuf and does not import LeRobot or install ML dependencies.
The first connection can prepare this transport environment with bundled uv and
Python 3.12. `SOURCCEY_ROBOT_PYTHON` can select an existing compatible Python for
development. The worker/protocol source lives in `scripts/robot_bridge`. See
[robot control](docs/robot-control.md) for ownership, hold/release and channel behavior.

Hold-to-drive base/lift controls and arm-joint steps require fresh observations and advertised
host support for protocol 1, command expiry, and stop. Commands are bounded; a sent
command is not evidence that physical movement completed. Enable controls explicitly,
then hold a direction; release/blur stops that movement while keeping robot actions
enabled. Stop disarms actions, requiring explicit re-enabling on the robot. Control
owned by another source remains view-only. Legacy protocol 0 remains
observable. A Stop action remains available when observations go stale.

The optional LeRobot package unlocks calibrated leader-arm teleop, dataset episode
replay, and bounded AI policy inference. Both the UI and Rust runtime enforce the
package requirement and require host-advertised expiring commands and stop support. LeRobot currently uses the standard robot command/observation
ports 5555/5556; the built-in manual transport respects other advertised ports.
Dataset/model refresh populates local choices. Teleop keyboard input expires after
350 ms and is released on blur/close. Stop checks the managed process tree, retries
remain possible after a failed stop, and loss of observations stops active LeRobot
processes. App exit also stops tracked LeRobot execution.

Built-in LLM providers use the same owner-scoped tool dispatcher as the panel.
They can discover/connect robots, inspect capabilities, retrieve observations and
camera frames, inspect actions/events, execute bounded movement/joint steps, stop,
and use the installed LeRobot operations. Package-dependent tools are advertised
only while LeRobot is installed, and execution rechecks installation. Camera bytes
travel as image parts for compatible models rather than as base64 text context;
local models without vision receive an explicit limitation. Camera frames are sent only on camera tool requests to the selected provider.
Chat tool traces retain image metadata, without camera image bytes. Provider image input formats follow the
[Ollama vision API](https://docs.ollama.com/capabilities/vision),
[Grok image API](https://docs.x.ai/developers/model-capabilities/images/understanding),
and [Gemini content API](https://ai.google.dev/api/generate-content).

New agent tokens default to **Full tool access** (`workspace:control`). This covers
robot execution and native package, model, SLAM, connection and update services.
Explicit **Read only** (`robots:read`) tokens retain read-only scope. Full tool
access cannot create/revoke credentials or pair devices.
Robot IDs are resolved inside the authenticated workspace, and tools cannot supply
an arbitrary execution endpoint, shell command, or executable. Robot connections can
create scoped pairing codes and agent tokens; use the local API address shown in
that dialog. Pairings are currently held in memory. The optional bridge command is run from a
Vulcan web-app source checkout on the same desktop; the loopback relay is not
exposed to other computers.

See [App tools, API and MCP](docs/app-tools.md) for the complete integration contract.

## Packages

Open **Settings → Packages**. The versioned catalog at
[packages/catalog.json](packages/catalog.json) defines package slots and supported
platforms:

- **LeRobot:** explicit installation using the desktop runtime installer, with
  progress, diagnostics, repair/removal, and local release versions. Add the AI
  engine separately, then review and download public Hugging Face policy models
  with pinned revisions, integrity checks, cancellation, and resumable retries.
  Downloaded models appear in the policy picker and chat tools; they never start
  execution automatically. Existing modules are detected.
- **Robot Harness:** planned task coordination package, marked Coming soon.
- **Sourccey SLAM:** connect its existing local service, open the map viewer, and
  let owner chat read tracking and map status. The SLAM runtime is managed separately.

See [packages/README.md](packages/README.md) for the extension contract. Unimplemented
packages cannot be installed. Closing the package dialog does not interrupt an
active install; reopening it restores progress.

## Checks

```sh
bun run lint
bun x tsc --noEmit
bun run build
bun run test
bun run test:setup
bun run test:workspace-ui
bun run test:robot-bridge
bun run test:rust
```

The workspace UI suite uses the built static frontend with mocked native boundaries;
it does not install packages or use a provider key. Install Playwright Chromium or
set `CHROME_PATH` to your browser executable before running browser checks. Rust tests cover the embedded
relay, provider adapters, execution arguments/scopes, package allowlist, checked
process termination, and existing desktop services. The robot-bridge suite exercises
a local simulated host, including observations, camera bytes, stale-link rejection,
legacy compatibility, command expiry, joint steps, and stopping. Hardware-specific
teleoperation and actual policy execution still need validation on a robot.

On Linux, `bun run test:desktop-ui` checks the real compiled Tauri webview and
native IPC, including hydration, package listing, AI connection status, the
authenticated robot WebSocket, dialogs, and LAN discovery. First compile the app
with `bun tauri dev` and keep its frontend server running, then start the matching
`webkit2gtk-driver` test tool in a separate terminal:

```sh
TAURI_WEBVIEW_AUTOMATION=true WebKitWebDriver --host=127.0.0.1 --port=4447
bun run test:desktop-ui
```

`WEBDRIVER_URL` and `TAURI_APP_PATH` override the driver address and compiled
binary. This suite opens its own native window, saves a screenshot to the system
temporary directory, and closes the test window. It does not install optional
packages or send movement commands.

For LeRobot recording development, `bun run test:recording` uses the optional
runtime prepared with `--with-lerobot`. Recording adapters remain under
`scripts/vr_recording`. Native robot commands require a robot and platform serial
permissions (for example, Linux `dialout` membership).

Build individually on each native OS with `bun run build:windows`,
`bun run build:macos`, or `bun run build:linux`. Add `--check` for signing
preflight. Windows retains SafeNet EV signing. `bun tauri build` selects the same
flow. Frontend exports are reused only after input and output verification;
compiler caches are retained. See [desktop releases](docs/desktop-releases.md)
for tag automation, the Windows signing runner, signing secrets and update-feed
migration. The **Settings → Updates** dialog shows release notes and download
progress, verifies signatures and requires robot operations to stop before
installation/restart. Generated output, Python environments, datasets, recordings,
installers, and secrets must remain untracked.

# Vulcan Studio

Discover Sourccey robots on your network, inspect their sensors, and chat with
an AI provider or local model from Windows, macOS, or Linux. You can open Studio
without a robot, a Vulcan account, or a model download.

[Set up with an agent](#set-up-with-an-agent) · [Run manually](#run-manually) · [Connect a model](#connections-and-discovery) · [Run checks](#checks)

## Set up with an agent

Paste one of these prompts into a coding agent that can run commands on your computer.

### First launch

```text
Set up Vulcan Studio from https://github.com/vulcan-forge/vulcan-studio.
Reuse my checkout if present, otherwise clone main. Read AGENTS.md and the
README. Check my OS and prerequisites, then follow “Run manually” to launch
the native app. Ask before installing system tools. Preserve my local changes
and .env. Skip optional packages, provider sign-in, and robot connections.
Verify the Studio window opens if you can see it. Otherwise tell me what
to check. Give me the command to start it again.
```

### Fix a failed launch

```text
In my Vulcan Studio checkout, run bun run setup:check and reproduce the
startup failure. Find the first failing command and explain the cause.
Keep secrets out of logs. Ask before changing system settings or project
files. Retry the failed step and tell me whether the native app starts.
```

### Try your first chat

Once Studio opens, open the sidebar and choose **Agents → Set up** for a
[provider](#connections-and-discovery) or [local model](#local-models).
After connecting, paste this into **Studio chat**.

```text
Help me get familiar with this workspace. What can I try without a robot?
Then explain how to discover a robot and check its status. Just walk me
through the steps without connecting to hardware or sending commands.
```

## Run manually

Install Git, Bun, Python 3, Rust, and the
[Tauri prerequisites for your OS](https://v2.tauri.app/start/prerequisites/).
Use the Node.js version in [`.nvmrc`](.nvmrc) or another version supported by
[`package.json`](package.json).

**Get the source** or open a terminal in the root of your existing checkout.

```sh
git clone https://github.com/vulcan-forge/vulcan-studio.git
cd vulcan-studio
```

**Check your tools and prepare the app.** On Windows, use `python` in place
of `python3` if that is how you run Python 3.

```sh
bun run setup:check
bun install --frozen-lockfile
python3 setup/desktop/setup_dev.py --use-https
```

**Launch Studio** from the repository root. Use this same command on future runs.

```sh
bun tauri dev
```

Look for **Discover robots** in the desktop window. Open **Agents** to start
a chat or **Robots** to explore connections. Press Ctrl+C in the terminal to
stop the development server.

### Optional setup and troubleshooting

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

The Rust process embeds the desktop agent adapters and robot registry. It starts a
private loopback relay on an available port and keeps workspace credentials in
process memory. The frontend uses Tauri IPC for API calls. WebSocket connections
use an authenticated loopback endpoint. No cloud account or external relay is
required to open the app.

Open **Agents** and select **Set up**. **Install** downloads a checksum-pinned client.
For Codex, Grok Build and Google Antigravity, select **Open** to complete provider sign-in
in your browser. Provider terms, availability, usage limits and charges apply.
For Claude Code, set `VULCAN_CLAUDE_API_KEY` in the environment used to start Desktop,
restart the app and choose **Connect**. This uses separately billed Anthropic API access.
Keep the key out of source control, browser storage and chat.

### Codex chat settings

Open the model name in the chat bar to see models reported by the installed Codex client.
Select a model, choose a supported reasoning effort and click **Apply**. **Fast mode**
starts off and appears only on supported models. Enabling it can increase plan usage.
Star the selection to use it for new chats. Studio passes these settings for each turn
without editing the Codex configuration file.

### Local models

1. Start a trusted OpenAI-compatible server on IPv4 loopback. The presets are Ollama (11434),
   LM Studio (1234), llama.cpp (8080), vLLM (8000) and SGLang (30000).
   Studio uses unauthenticated `GET /v1/models` and `POST /v1/chat/completions`.
2. Load a compatible model. For [Inkling 2 Mini](https://huggingface.co/thinkingmachines/Inkling-2-Mini),
   use a current llama.cpp build with a compatible GGUF file. Check the license
   and available memory for your specific model.
3. Open **Agents → Local model → Set up**, select the server, choose a model and click
   **Connect model**. Disconnect to change the server or model. Desktop remembers the port
   and model ID and checks availability after restart.
4. Start a chat. All connected providers can propose Studio actions. Codex and
   Claude Code also support native sensor reads. See [Agent activity](docs/app-tools.md)
   for operator review and search.

Desktop chat with a selected native LAN robot uses your provider sign-in and does
not require a Vulcan account or spend Vulcan tasks. The chosen provider receives
the prompt and, with robot tools on, the selected robot’s current state.
A local model server may forward requests to another service.
Web and phone requests always travel through the Vulcan relay and require approval on Desktop.

For metered agent tools, select **Sign in with Vulcan** in the top-right account menu, check the matching code and approve on the website. The allowance is one robot
and 50 successful robot tasks per Vulcan account across linked remote and external clients.
Additional robots or tasks require an active subscription. Access is checked
online. The system credential manager restores your session after restarting. Linux requires an unlocked Secret Service keyring.

Web and phone requests are opt-in. Link the same account on each device, enable
web and phone requests in the account menu, then review the conversation and approve or decline
each request on this desktop. The hosted app relays that conversation and reply.
The desktop keeps the provider login local. The build uses `VULCAN_APP_ORIGIN`
(default `https://app.vulcanrobotics.ai`) and `NEXT_PUBLIC_VULCAN_SITE`
(default `https://vulcanrobotics.ai`). Configure the corresponding Vulcan app
and website access services before testing linked devices.

**Discover robots** scans the desktop LAN using the existing Sourccey discovery
protocol and combines observations with paired bridges. No LeRobot installation
is needed for discovery. Open **Controls** for cameras, LiDAR, and manual
driving. The default speed is **Medium** (0.9). **Enable** and **Disable** control
manual input. To clear the displayed log history, open **Robot logs** and select
**Clear**. New entries still appear and the robot retains its logs.

**Status** samples the visible data every five seconds. Expand a history to
load it. Closing the history or leaving Status stops those requests. The live
connection continues monitoring robot state for driving and safety.

Connecting a robot verifies both its advertised command and observation sockets.
A small embedded Python worker speaks the Sourccey wire protocol directly; it uses
only pyzmq and protobuf and does not import LeRobot or install ML dependencies.
The first connection can prepare this transport environment with bundled uv and
Python 3.12. `SOURCCEY_ROBOT_PYTHON` can select an existing compatible Python for
development. The worker/protocol source lives in `scripts/robot_bridge`. See
[robot control](docs/robot-control.md) for ownership, hold/release and channel behavior.

Hold-to-drive base/lift controls and arm-joint steps require fresh observations and advertised
host support for protocol 1, command expiry, and stop. Commands are bounded; a sent
command is not evidence that physical movement completed. If controls are disabled,
select **Enable**. Hold a direction to move. Releasing the button or losing
focus stops the movement. Stop disarms actions, requiring explicit re-enabling on the robot. Control
owned by another source remains view-only. Legacy protocol 0 remains
observable. A Stop action remains available when observations go stale.

### Camera teleoperation

Connect a LAN robot and open **Controls → Teleoperator → Camera teleoperator**.
**Manual** mode works without an account or API key. Use the drive pad and
choose **Preview** if you want to see your local camera.

For optional gesture recognition, select **AI gestures** and enter an OpenAI API
key with access to `gpt-6.3-astra`. The native process verifies the model and holds
the key in memory until **Disconnect AI** or app exit. Chat settings stay unchanged.

1. Select a front-facing computer camera and choose **Preview**. Frame one person
   with both hands and the torso visible. Preview is local and mirrored.
2. Edit **Wheel gestures** or clear the field for arms only. Enable **Record locally**
   before starting to save the operator's image, observations and commands.
3. Choose **Start teleoperator**. While running, the app sends unmirrored snapshots
   and gesture instructions to OpenAI with `store: false`. API charges apply.
   Hold each pose until a prediction arrives. The model selects one step per
   prediction. Each arm step changes shoulder lift, elbow flex or gripper by one
   normalized unit. Wheel commands use speed 0.1 for 150 ms.
4. **Stop teleoperator** ends the session. **Stop robot** also sends the host stop.
   Losing focus, closing the panel, stale feedback or camera loss disarms control.
   Sessions end after five minutes. Keep the robot clear of people and obstacles
   and keep the hardware stop accessible. Gesture recognition can make mistakes.

Recording needs the optional LeRobot package. Each session produces a local
LeRobot v3 episode under `~/.cache/huggingface/lerobot/vulcan-studio/camera-*`.
The target rate is 4 Hz. `elapsed_seconds` records actual sample times. The
action vector uses sent targets with stationary base values and observed joint
positions on hold frames. It describes commands, not measured outcomes.
The app buffers samples in memory and finalizes on stop or normal exit.
Force-quitting can lose unfinished data. No dataset is published to the Hub.

### LeRobot operations

The optional LeRobot package unlocks calibrated leader-arm teleop, dataset episode
replay, and bounded AI policy inference. Both the UI and Rust runtime enforce the
package requirement and require host-advertised expiring commands and stop support. LeRobot currently uses the standard robot command/observation
ports 5555/5556; the built-in manual transport respects other advertised ports.
Dataset/model refresh populates local choices. Teleop keyboard input expires after
350 ms and is released on blur/close. Stop checks the managed process tree, retries
remain possible after a failed stop, and loss of observations stops active LeRobot
processes. App exit also stops tracked LeRobot execution.

Built-in chat receives a temporary read-only MCP credential limited to
12 calls per turn. It can list bridges, discover robots and read status
and logs. The credential is revoked on completion or cancellation. A turn
with successful tool use counts once. Standalone API and MCP calls targeting
a robot count individually. Manual controls and safety actions stay separate.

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
- **Sourccey SLAM:** connect its existing local service, open the map viewer, and
  let owner chat read tracking and map status. The SLAM runtime is managed separately.

Robot Harness is built into Desktop, rather than installed as a package. Its LLM tools summarize robot context, capture exact camera frames, attach suggested points/boxes, and preview routes using the connected SLAM service. Open the Robot Harness section in the robot drawer, or ask a tool-capable model to use it. It never dispatches movement. See [Robot Harness](docs/robot-harness.md).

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

Pull requests and pushes to `main` run **Desktop validation**, including frontend
and update UI tests and native compilation on Windows, Linux, and both Mac
architectures. Version tags trigger the separate signed release pipeline. The
workspace checks for updates automatically and shows **Review update** when one
is available; users choose when to download, install, and restart.

## Vulcan Plus

Link the same Vulcan account in the account menu and on each device. Upgrade and manage billing through **Account → Vulcan plan** on the website. Returning to the desktop refreshes usage. Sessions expire after 90 days of inactivity or when revoked under **Account → Devices**. The app checks official CLI login status on startup. Only provider names and the per-device sharing preference are saved in the webview. The subscription survives sign-out. Phone chat can share its task reservation with a paired desktop on the same account. Deploy the matching Vulcan app service first. See `vulcan-app/docs/subscriptions.md`.

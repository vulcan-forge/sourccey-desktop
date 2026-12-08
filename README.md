# Sourccey Vulcan Desktop

A desktop workspace for discovering robots and chatting with an LLM. The opening
screen matches the Sourccey web app: **Discover robots**, AI connections in the
sidebar, and chat once a provider is connected. No account, robot runtime download,
or setup wizard is required to open the workspace.

The app is desktop-only (Windows, macOS, Linux). Robot hosting, touchscreen UI,
Wi-Fi/hotspot management, device provisioning, and kiosk installers have been removed.
Your operating system manages networking.

## Development

Install Git, Bun, a Node.js version supported by `package.json`, Rust, and the
platform's Tauri build prerequisites. Python is needed only for the developer
setup helper; uv and the LeRobot runtime are optional packages.

```sh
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

## Connections and discovery

The Rust process embeds the web app's AI adapters and robot registry. It starts a
private loopback relay on an available port and keeps workspace credentials in
process memory. The frontend uses Tauri IPC for API calls. WebSocket connections
use an authenticated loopback endpoint. No cloud account or external relay is
required to open the app.

AI connections support local Ollama, Grok, and Gemini, matching the web app.
ChatGPT and Claude slots remain unavailable as on the website. API keys stay in
Rust memory and must be reconnected after restarting. Local Ollama must already
be running with a compatible installed model; connecting never silently installs
one. Chat works independently of a robot. Conversations currently last for the
open app session.

**Discover robots** scans the desktop LAN using the existing Sourccey discovery
protocol and combines observations with paired bridges. No LeRobot installation
is needed for discovery. Real robot observations and AI tools are read-only.
LeRobot teleoperation remains an optional separate toolset. Robot connections can
create scoped pairing codes and agent tokens; use the local API address shown in
that dialog. Pairings are currently held in memory. The optional bridge command is run from a
Vulcan web-app source checkout on the same desktop; the loopback relay is not
exposed to other computers.

## Packages

Open **Packages** in the sidebar. The versioned catalog at
[packages/catalog.json](packages/catalog.json) defines package slots and supported
platforms:

- **LeRobot:** explicit installation using the desktop runtime installer, with
  progress, diagnostics, error reporting, and retry. Existing modules are detected.
- **Sourccey Harness:** reserved slot; installer integration is pending.
- **SLAM tools:** reserved slot; installer integration is pending.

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
bun run test:rust
```

The workspace UI suite uses the built static frontend with mocked native boundaries;
it does not install packages or use a provider key. Install Playwright Chromium or
set `CHROME_PATH` to your browser executable before running browser checks. Rust tests cover the embedded
relay, provider adapters, package allowlist, and existing desktop services.

For LeRobot recording development, `bun run test:recording` uses the optional
runtime prepared with `--with-lerobot`. Recording adapters remain under
`scripts/vr_recording`. Native robot commands require a robot and platform serial
permissions (for example, Linux `dialout` membership).

Official builds use `bun tauri build` and the platform release scripts under
`scripts/build`. Signing credentials and platform signing prerequisites are still
required for releases. Generated output, Python environments, datasets, recordings,
installers, and secrets must remain untracked.

# Vulcan Studio

Discover Sourccey robots on your network, inspect live sensors, and chat with
an AI provider or local model on Windows, macOS, or Linux. You can open Studio
without a robot, a Vulcan account, or a model download.

[Set up with an agent](#set-up-with-an-agent) · [Run manually](#run-manually) · [First chat](#first-chat) · [Documentation](#documentation)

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

## First chat

Open **Agents → Set up** and follow the prompts for your provider. For a local
server, choose **Agents → Local model → Set up**, select a running model, and
click **Connect model**. Keep API keys out of chat.

Try this in Studio before connecting hardware.

```text
Walk me through discovering a robot on my network and checking its status.
Explain what I should see at each step. Don't connect or send commands.
```

When you're ready, open **Robots → Discover robots**. Discovery works without
LeRobot. You can add optional packages later in **Settings → Packages**.

## Documentation

- [Setup options and troubleshooting](docs/studio-guide.md#optional-setup-and-troubleshooting)
- [Providers, local models, and discovery](docs/studio-guide.md#connections-and-discovery)
- [Robot controls](docs/robot-control.md), [camera teleoperation](docs/studio-guide.md#camera-teleoperation), and [LeRobot](docs/studio-guide.md#lerobot-operations)
- [Agent tools, API, and MCP](docs/app-tools.md)
- [Local development checks](docs/studio-guide.md#checks)
- [Publishing a release](docs/desktop-releases.md) · [GitHub Releases](https://github.com/vulcan-forge/vulcan-studio/releases)

Run checks locally while developing. Only stable tags such as `v0.1.5` trigger
GitHub Actions. Branch pushes, pull requests, and release candidates skip it.

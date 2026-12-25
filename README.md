# Vulcan Studio

**One desktop workspace for your AI agents and robots.**

Pick an agent, select a robot, and ask what it sees. Check the live camera
feed alongside the conversation, inspect sensor readings, and review a
proposed move before you run it.

Studio supports **Sourccey** today. We're building toward a workspace where
you can switch between different kinds of robots and keep using the same
agents, chat, and controls.

[Set up with an agent](#set-up-with-an-agent) · [Run manually](#run-manually) · [First chat](#first-chat) · [Docs](#documentation)

## What you can do

- **Bring your agent.** Connect Codex, Claude Code, Grok Build, Antigravity,
  or a local model. Codex and Claude Code can read sensors directly.
- **Inspect a robot.** Discover it on your network, open its cameras, and
  compare live readings with recent logs.
- **Review actions.** Check the selected robot and proposed movement beside
  chat. Choose **Run once** to approve a single request.
- **Work from your phone.** Link your devices to send requests back to
  Studio. You approve each request on the desktop.

Studio runs on Windows, macOS, and Linux. You can explore the workspace
without a robot or a Vulcan account.

## Set up with an agent

Paste this prompt into a coding agent that can run commands on your computer.

```text
Set up Vulcan Studio from https://github.com/vulcan-forge/vulcan-studio.
Reuse my checkout if present, otherwise clone main. Read AGENTS.md and the
README. Check my OS and prerequisites, then follow “Run manually” to launch
the native app. Ask before installing system tools. Preserve my local changes
and .env. Skip optional packages, provider sign-in, and robot connections.
Verify the Studio window opens if you can see it. Otherwise tell me what
to check. Give me the command to start it again.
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

When **Discover robots** appears, you're ready. Press Ctrl+C in the terminal
to stop the development server. If startup fails, try the
[troubleshooting prompt](docs/studio-guide.md#fix-a-failed-launch).

## First chat

Open **Agents → Set up** and follow the prompts for your provider. For a local
server, choose **Agents → Local model → Set up**, select a running model, and
click **Connect model**. Keep API keys out of chat.

Try this in Studio before connecting hardware.

```text
Walk me through discovering a robot on my network and checking its status.
Explain what I should see at each step. Don't connect or send commands.
```

With a Sourccey connected, select it and try this with Codex or Claude Code.

```text
Read the selected robot's status and summarize any warnings. Tell me which
readings are stale or missing. Don't move the robot or change any settings.
```

## Documentation

- [Setup options and troubleshooting](docs/studio-guide.md#optional-setup-and-troubleshooting)
- [Providers, local models, and discovery](docs/studio-guide.md#connections-and-discovery)
- [Robot controls](docs/robot-control.md), [camera teleoperation](docs/studio-guide.md#camera-teleoperation), and [LeRobot](docs/studio-guide.md#lerobot-operations)
- [Agent tools, API, and MCP](docs/app-tools.md)
- [Local development checks](docs/studio-guide.md#checks)
- [Publishing a release](docs/desktop-releases.md) · [GitHub Releases](https://github.com/vulcan-forge/vulcan-studio/releases)

Run checks locally while developing. Only stable tags such as `v0.1.5` trigger
GitHub Actions. Branch pushes, pull requests, and release candidates skip it.

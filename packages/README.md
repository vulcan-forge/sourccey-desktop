# Desktop packages

`catalog.json` is the versioned source for the desktop package panel and native
package list. Adding a slot does not enable arbitrary command execution.

Each package has a stable `id`, name, description, supported platform list,
registered native `driver`, and optional runtime `module`. The `integration` field distinguishes a downloadable `runtime`, an existing
`local-service`, and a `planned` package. The registered `lerobot` driver
installs the LeRobot runtime. Whisper Base has its own optional CPU driver. Sourccey SLAM supports a managed Windows x64 package or a local service;
Robot Harness is built into Desktop and is not an installable package. See [the helper workflow](../docs/robot-harness.md).

Install drivers belong in `src-tauri/src/packages.rs`. They must report actual
runtime status, validate IDs and platform compatibility, serialize conflicting
operations, and expose progress and failures. Credentials and local runtime files
belong in the OS application-data directory, outside the source tree. Development
LeRobot environments may use the existing `modules/lerobot-vulcan` checkout.

The shell, robot discovery, observation transport, bounded manual controls, and LLM
connections work with no optional packages installed. The base transport is embedded
under `scripts/robot_bridge`; it depends only on pyzmq/protobuf. LeRobot-specific
teleop, replay, and policy operations are checked in Rust and in the panel.
Future package registration must define compatible runtime releases and verified
artifacts before enabling new installers. Sourccey SLAM uses a pinned archive and a separate local map directory.

The workspace UI/styles and AI/registry adapters were brought over from the local
`vulcan-app/apps/web` and `vulcan-app/apps/backend` source. `src/workspace/lib/transport.ts`
and `src-tauri/src/workspace/mod.rs` adapt them for a static desktop bundle. Future
changes to these snapshots should be reconciled with the web app. This branch does
not modify or deploy the website repository.

## Runtime and content manager (catalog schema 2)

The package panel separates the package runtime, optional AI engine dependencies,
and policy content. The LeRobot driver supports install, repair, optional AI
engine installation, and removal. Native status includes the actual local
release tag/commit, missing requirements, and whether a developer checkout is in
use. Developer checkouts cannot be removed from the UI. Removing a packaged
runtime retains downloaded models. Package changes refuse active workspace
controllers; Stop does not wait for an installer to finish.

The bundled catalog is the trust root for IDs, native drivers, platform support,
minimum app version (`requiresApp`), install target, and supported `contentTypes`.
It is not a remote command/plugin feed. See
[the SLAM integration](slam/README.md). The existing LeRobot release installer keeps its current checksum configuration:
`SOURCCEY_ENFORCE_LEROBOT_CHECKSUM=true` requires a configured SHA-256 value or
archive sidecar. The currently published runtime archive has no accessible
`.sha256` sidecar; release publishing must provide that metadata before checksum
enforcement can become the runtime default. The new model downloader always
verifies its content checksums.

### Optional policy content

Under **Packages → Manage LeRobot → AI models**, enter a public Hugging Face
policy repository, optionally a tag/branch/commit, then choose **Review download**.
The review resolves an immutable commit, shows size, free disk space, license,
policy type, and observation/action features. Only **Download model** transfers
weights. No robot process is started. AI engine dependencies and model downloads
are independent; some policies need additional dependencies beyond XVLA.

The native downloader uses Hugging Face HTTPS metadata and resolve endpoints.
It currently supports public, ungated repositories with a root `config.json`
containing LeRobot `type`, `input_features`, and `output_features`, plus
safetensors weights. It includes JSON/tokenizer assets and excludes Python code,
pickle weights, datasets, videos, and notebooks. Files have Hub-provided LFS
SHA-256 or Git blob SHA-1 checksums, verified before publication. Snapshots become
visible only after every selected file is verified and an installation receipt
is written. Git revisions and content hashes remain fixed during retry.

Storage under the OS application's data directory:

```
packages/
  download.json             # last download and pinned retry plan, no chat data
  blobs/                    # verified content-addressed files and .part files
  staging/<model-id>/        # invisible until complete
  models/<model-id>/         # installed snapshot and .sourccey-model.json receipt
```

HTTP range requests bound each transfer to 8 MiB. Cancel stops between read
chunks; a stalled HTTP request can take up to the 60-second network timeout.
Retry resumes partial files and reuses verified blobs, including after restarting
the app. Model snapshots share blobs through hard links, falling back to copying.
The installer checks free space conservatively for that fallback. Removal deletes
the snapshot and unreferenced complete blobs; partial downloads are kept for retry.

Downloaded models appear in `list_lerobot_models` alongside the existing local
model library, and the policy picker refreshes on opening AI policy. Managed
model IDs or local snapshot paths resolve to their pinned snapshots; integrity
is checked again before inference. Downloaded is not a hardware compatibility
claim: compare the policy's features, calibration, and hardware requirements with
the connected robot. Existing runtime ownership, fresh observations, command
support, controller exclusivity, and bounded execution checks still apply.

Native IPC: `list_packages`, `install_package` (optional action: `install`,
`repair`, `ai-engine`, `remove`), `preview_package_model`,
`download_package_model` (reviewed plan ID), `package_download_status`,
`cancel_package_download`, `retry_package_download`, `remove_package_model`.
Downloads are explicit desktop actions; the LLM tool catalog can list/run
installed policies but cannot initiate installations. The public web preview
shows the package layout and directs installation to the desktop app.

## Whisper Base dictation

The optional Windows x64 CPU package is available from the microphone in the chat composer and from Packages. The package ID is `whisper-base`. Use **Test sample** to transcribe synthetic English speech without opening a microphone or contacting a provider. **Remove** deletes the local engine and model. First installation requires about 150 MiB of downloads.

The native driver in `src-tauri/src/packages/whisper.rs` pins the whisper.cpp CPU archive and the Whisper Base English model by SHA-256. The file allowlist, MIT notices and synthetic sample are in `src-tauri/src/packages/whisper/`. Keep archive hashes and all extracted binary hashes in sync on upgrades. The model and executable are optional and stored outside the checkout.

**Record** opens the selected robot's enabled microphone over trusted SSH and its private schema-4 audio endpoint. The robot needs continuous listening support. Wait for **Listening**, speak, and choose **Done** within 20 seconds. The foreground composer owns the request. The native command is unavailable through MCP, generic tools and web relays. A microphone level grant does not start dictation.

Desktop and the remote helper exchange heartbeats while recording. Ordinary disconnects, focus loss, cancellation and missing heartbeats end the request. The helper requests Stop in its cleanup path. If the host itself fails to acknowledge Stop, check the microphone activity in kiosk Audio settings and disable it there. The underlying host may retain up to 6.4 seconds in its bounded RAM buffer after Stop. Desktop passes the WAV via stdin, keeps the result in an editable draft and does not save an audio file. Only sending a draft submits text through the selected chat.

For testing, run `python -B tests/workspace/test_dictation.py`, the workspace browser suite, and from src-tauri run `cargo test --bin VulcanStudio whisper_end_to_end -- --ignored` on Windows x64 to test the real package in a disposable directory.

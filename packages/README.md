# Desktop packages

`catalog.json` is the versioned source for the desktop package panel and native
package list. Adding a slot does not enable arbitrary command execution.

Each package has a stable `id`, name, description, supported platform list,
registered native `driver`, and optional runtime `module`. The `integration` field distinguishes a downloadable `runtime`, an existing
`local-service`, and a `planned` package. Only the registered `lerobot` driver
currently installs a runtime. Sourccey SLAM connects to its existing local service;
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
artifacts before enabling new installers. Sourccey SLAM has a local-service connector; its
downloadable release lifecycle still needs a published artifact and native driver.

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
It is not a remote command/plugin feed. Register a native driver before enabling runtime downloads for
SLAM, define compatible releases and dependencies, and test its
lifecycle. SLAM currently connects to an independently managed service; see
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

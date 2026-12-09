# Desktop packages

`catalog.json` is the versioned source for the desktop package panel and native
package list. Adding a slot does not enable arbitrary command execution.

Each package has a stable `id`, name, description, supported platform list,
registered native `driver`, and optional runtime `module`. A null driver means
**Coming soon**. Only the registered `lerobot` driver is currently installable.

Install drivers belong in `src-tauri/src/packages.rs`. They must report actual
runtime status, validate IDs and platform compatibility, serialize conflicting
operations, and expose progress and failures. Credentials and local runtime files
belong in the OS application-data directory, outside the source tree. Development
LeRobot environments may use the existing `modules/lerobot-vulcan` checkout.

The shell, robot discovery, observation transport, bounded manual controls, and LLM
connections work with no optional packages installed. The base transport is embedded
under `scripts/robot_bridge`; it depends only on pyzmq/protobuf. LeRobot-specific
teleop, replay, and policy operations are checked in Rust and in the panel.
Future package registration should include compatibility/version metadata and
verified artifacts before enabling new installers. Harness and SLAM have reserved
slots only; their source repositories, dependencies, and lifecycle still need to
be integrated.

The workspace UI/styles and AI/registry adapters were brought over from the local
`vulcan-app/apps/web` and `vulcan-app/apps/backend` source. `src/workspace/lib/transport.ts`
and `src-tauri/src/workspace/mod.rs` adapt them for a static desktop bundle. Future
changes to these snapshots should be reconciled with the web app. This branch does
not modify or deploy the website repository.

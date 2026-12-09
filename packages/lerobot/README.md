# LeRobot

The `lerobot` catalog slot uses the existing `LocalSetupService` desktop installer.
It prepares the optional `lerobot-vulcan` module and its Python environment. The
base workspace never installs or starts this runtime automatically.

Installed capabilities are exposed in the robot drawer's LeRobot tab and in the
built-in LLM tool catalog: leader-arm teleop, bounded keyboard input, local dataset
discovery and replay, cached policy discovery, and bounded policy inference. The
same Rust dispatcher enforces installation, workspace ownership, live observation
freshness, standard host ports, and one active controller per robot. Stop uses
checked process termination and can be retried. Observations, cameras, manual
base/joint commands, and action/event histories belong to the base app.

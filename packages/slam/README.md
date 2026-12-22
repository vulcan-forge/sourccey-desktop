# Sourccey SLAM

Open **Settings → Packages → Manage Sourccey SLAM**. On Windows x64 choose **Install from file** and select the matching ZIP from the SLAM build. **Download SLAM** is available when this Desktop build pins a published GitHub release. Both paths verify the embedded archive digest, unpack only the executable and license, then verify the executable again before launch.

- **Start viewer** opens a local session without forwarding scans. Use **Open map** to show it in the browser.
- **Start mapping** explicitly shares only the selected LAN robot’s LiDAR with the local package. One scan may be in flight at a time. Studio requests the latest observation from its current bridge at most five times per second. No extra ZMQ consumer, image capture, microphone, cloud service or motion is involved.
- The header indicator leads back to the controls. **Stop SLAM** closes the child pipe and saves the map. Robot changes or link epoch changes end the feed. Stale observations are skipped. The service has no drive or supervised trip endpoints in Studio mode.
- Maps stay under Studio app data in `packages/slam-maps`, partitioned by robot ID and LAN address. A viewer launched without a robot uses a separate session. Removal only affects `packages/slam-runtime`. A change of LAN address selects a different session.
- **Connect an existing service** validates the local HTTP port, normally 7410. Its owner supplies input separately. **Disconnect SLAM** forgets that connection and leaves the service and its maps intact. Disconnect it before starting a managed session.

## Release preparation

Run `python tools/studio_package.py` in the SLAM repository and copy the generated Windows descriptor beside this README. Keep the exact ZIP from that build. A null tag leaves automatic network downloads off. After publishing and verifying that the matching asset can be downloaded without credentials, pin its immutable tag in the descriptor and rebuild Desktop. The URL is fixed to the project's GitHub releases. Do not embed private tokens.

For the native simulator set `VULCAN_SLAM_TEST_ZIP` to the pinned archive and run `cargo test --locked --bin VulcanStudio -- packages::slam --include-ignored --test-threads=1` in src-tauri. The regular workspace UI suite covers both connection paths. Agent tools expose package state, service status, map queries, and managed Stop. Installation and starting live input require the operator in Studio.

When connected, Vulcan's owner chat and owner-scoped MCP catalog advertise
`get_slam_status`. It returns tracking, receipt/acquisition freshness, sensor
health, coverage and the last map pose. `usablePose` is null unless tracking is
active and reported input age is under two seconds. Frames are map metres/radians;
receipt freshness cannot establish synchronized acquisition. This status tool has
no motion or map editing capability. External reader tokens cannot access the
owner's spatial session. The SLAM project's richer MCP adapter remains available
separately; its supervised movement policies are unchanged.

The connector accepts only an explicit port on 127.0.0.1, disables proxies and
redirects, bounds response size, and times out unavailable services. No maps,
cameras, credentials, or adapter source files are copied into this repository.

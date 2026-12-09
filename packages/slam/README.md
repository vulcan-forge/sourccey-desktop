# Sourccey SLAM

Sourccey SLAM is an existing spatial service:
https://github.com/vulcan-forge/sourccey-slam

In **Packages → Manage Sourccey SLAM**, connect its local HTTP port (7410 by
default). The native connector verifies `/api/status` before saving the port.
**Open map** opens its existing viewer. **Disconnect SLAM** forgets the desktop
connection; it does not stop the independently managed service or delete maps.
Restarting Vulcan restores the connection preference and checks live availability.

This entry is a local-service integration, not a downloadable runtime installer.
No release artifact has been registered in the desktop catalog. Start the compiled
service from its checkout, using its own session directory:

```sh
target/release/sourccey-slam --session sessions/default
```

The service remains responsible for its observation adapter, calibration, map
storage, viewer, and existing stdio MCP adapter. Vulcan does not create another
ZeroMQ observation consumer or automatically send observations or movement.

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

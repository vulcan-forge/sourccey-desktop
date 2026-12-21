# Built-in Robot Harness

Robot Harness is a Desktop module, not an installable package, separate daemon, robot driver, or kiosk feature. Rust lives in `src-tauri/src/workspace/harness/`; reusable React renderers and the panel live in `src/workspace/harness/`. It ships with Desktop updates and adds no dependencies.

## Tools and workflow

The shared authenticated dispatcher exposes these helpers to local tool-capable Ollama models, API clients and MCP clients:

1. `get_harness_capabilities`: discover the workflow, tool names, limits and model guidance. Schemas are advertised in the shared tool catalog.
2. `get_harness_context(robot_id)`: compact actual state, receipt freshness, reported capabilities, per-sensor health and optional SLAM status. This does not capture images. Missing data stays unknown.
3. `capture_harness_camera(robot_id, camera)`: retrieve an existing fresh camera image through Desktop's robot tools. Returns the original image and a `visualId`; no independent observation consumer is started.
4. `annotate_harness_camera(robot_id, visual_id, markers)`: attach points or boxes to that retained image. Each marker has `kind`, `label`, `x`, `y`; boxes additionally require `width` and `height`. Coordinates are 0..1, top-left origin, X right and Y down. Boxes must fit inside the image. Annotations are suggestions, never measured detections or physical destinations.
5. `preview_harness_route(robot_id, goal_x, goal_y, radius, standoff)`: request a supported-space route from the configured SLAM service. Inputs use metres in its map frame. The native robot connection must match the live SLAM adapter address. Before/after tracking, service epoch, source and revision must agree, the pose must be usable, and the route must be fresh and explicitly preview-only. Failure returns an error without movement. Radius and standoff are explicit planning inputs, not calibrated hardware dimensions.
6. `get_harness_visuals(robot_id)` / `get_harness_visual(robot_id, visual_id)`: list metadata or retrieve a retained visual.
7. `clear_harness_visuals(robot_id)`: remove this workspace's retained visuals for the selected robot.

Open the connected robot drawer's **Robot Harness** section to capture a frame, click to place labeled points, inspect annotations created by a model, enter a SLAM target or inspect route geometry. Keyboard Enter/Space on the captured image places a point at its center. Tool-result traces have **Show saved visual**, which retrieves retained data without taking another image. LLMs can also create boxes. React renders labels as text; no supplied HTML/SVG is executed.

The model receives the original camera image through the provider's existing image-content support plus structured marker coordinates. The overlay is rendered in Desktop; it is not painted into a replacement image sent to the model. Nonvision models can use structured context, geometry and tools but cannot claim to see camera images. A route diagram shows its target, reported pose and path using the same pixels-per-metre scale on both axes, with a metre scale bar. It does not draw an occupancy map or prove physical clearance. Panel and chat previews show their age, observation age/basis and remaining retention time. Expiry uses server-reported age plus monotonic client elapsed time, works without successful polling, removes the image and marker controls, and leaves an explicit expired message. A route whose retained map input has aged past two seconds is labeled stale.

## Model access and permissions

One prompt in `src-tauri/src/workspace/harness/system-prompt.txt` is used by local generation and the existing hosted/subscription adapters. Native MCP initialization returns the same guidance, and capability/tool descriptions explain the workflow to external clients. Third-party MCP clients decide how to incorporate server instructions into their own prompts.

See [Connected Studio agents](app-tools.md) for current provider authentication, operator review and tool scope.

The **App tools** switch disables helper access along with other model tools. Tools are limited to the authenticated native Desktop workspace and its visible robots. Read-only tokens can inspect capabilities/context and existing previews. Capturing/annotating, route previews and clearing require full tool access because they change retained UI state. Models cannot supply remote endpoints, tokens, arbitrary files, executables, transforms or robot commands through helper arguments.

## Evidence and lifecycle

Camera records preserve their original observed receipt time. Adding annotations never refreshes capture age. The baseline observation sequence is labeled separately; it is not claimed to be the image's capture sequence. Receipt freshness does not prove simultaneous sensor exposure. Map previews preserve an opaque hashed source ID, map time and revision; private source paths stay redacted. Selecting a robot alone does not verify its SLAM source. `get_harness_context` reports `slamRobotAssociation` and detailed `slamAssociation` evidence. Verification matches the documented `inkling/<private IPv4>` adapter source against the selected robot’s fresh native LAN connection, requires acquisition-fresh SLAM tracking, and records its source hash and service epoch. Route previews recheck this evidence around planning and report `robotAssociation: verified` with `associationEvidence` only after it passes. Mismatched addresses, unknown sources, receipt-only/replayed input, missing service epochs, stale observations and service restarts fail closed. Use the SLAM Inkling adapter with `SLAM_EPOCH_CLOCK=1` and synchronized clocks to report acquisition freshness. Legacy services without stream-clock epochs must be updated. Verification identifies the service-reported adapter address, not cryptographic hardware identity, physical calibration or clearance; it does not authorize route execution. Image coordinates are never converted into map coordinates without calibration.

Visuals live only in bounded process memory: eight per workspace, 32 globally, up to 24 markers per image, and a 120-second monotonic expiry. Images remain subject to Desktop's existing image-size limit. Oldest records are evicted at capacity. There is no recording, transcript persistence, background upload, automatic task execution or robot-side installation. Polling the panel lists retained metadata only; it does not capture new frames.

Physical motion still uses existing bounded Desktop tools, controller ownership, robot-local expiry and Stop. A preview is not authorization, a sent command is not completion, and SLAM remains an independent optional service. No changes to the robot's observation/action wire schema are introduced.

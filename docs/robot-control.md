# Connecting the desktop to the robot host

The robot and desktop share one robot host protocol. Keep `sourccey-host` running
on the robot; do not launch a competing hardware process from the desktop.
Discovery advertises the LAN command and observation ports (normally 5555/5556).
The lightweight desktop worker connects without LeRobot. Opening a connection
only subscribes to observations; it sends no motion commands.

Start accepting actions on the robot. Desktop keeps ZeroMQ sockets open on
the advertised ports (default 5555 for commands and 5556 for observations).
The paired browser uses the relay. On hosts advertising control.drivers the
browser and Desktop can operate separate parts at once. Wheels, lift and
each arm have independent claims. Releasing wheels frees them immediately.
Desktop motion requires `actions_enabled`, an unclaimed or `lan` owner,
fresh observations and protocol-3 expiry/stop capabilities. A kiosk or cloud
owner keeps the desktop view-only until an explicit kiosk handover. Individual
base, lift and arm controls also require their reported readiness; arm steps need
normalized observed joints. Missing values remain unknown.

Install matching protocol 3 releases on the host and workstation before connecting.
Both grippers use 0 closed to 100 open. Reset targets the original calibration
pose using live feedback from all twelve joints. Empty the grippers first.
Both shoulder lifts range from −100 down to +100 up. Positive deltas raise either
arm. Zero denotes mid-travel. Only use poses and policies authored in this convention.

In Controls, a newly started robot accepts manual input once it is ready.
If the panel shows **Enable**, select it to re-enable manual input. Moving focus
to chat stops a hold and keeps your Enable setting. Click inside Controls and
press a fresh key to resume. A stale link or lost ownership requires re-enabling.
WASD/arrows drive, Z/X rotate, Q/E or Page Up/Down move the lift. Keyboard shortcuts
ignore text inputs and tabs. Commands renew every 140ms with a 350ms local lease
and a 300ms deadline relative to the observed robot clock. Pointer release,
keyboard release, blur, hiding/closing the panel, stale observations or ownership
loss stops renewals. Fenced controller sequence numbers reject late requests.
Release sends zero base velocity (and the observed lift hold position when needed)
without disabling action acceptance. **Stop** explicitly sends `stop_motion` and
disarms robot actions. Re-enable them on the robot before moving again.

Status retains all reported joint/base state, sensor JSON and desktop action/event
history without LeRobot. A command marked sent/accepted confirms dispatch only;
inspect observations to determine the physical result. LeRobot remains an optional
package for teleop, replay and policy execution. Stop these operations before
manual driving or installing a desktop update.

The Vulcan web app uses the kiosk's three `vulcan-robot/v1` WebSocket channels:
actions, observations and events. It requires all three channels for movement,
uses short host-clock deadlines, and never automatically reconnects/replays
movement after a lost session. Drive and Status show live cameras, arm state,
action acknowledgements and event results. Software audio flags remain explicit.
LAN peripheral event access on port 5557 is separate from the desktop's local
execution history; it must be explicitly exposed and allowlisted on the robot.
This update does not change that robot configuration.

No persistent chat/audit recorder is added. These changes do not install software
on the robot or alter the working kiosk.

## Fleets

Use **Fleets** in the Studio sidebar to give two or more local robots the same
base movement command. Fleet names and membership stay on this PC. Each robot
needs a stable device ID. Studio does not link saved fleet members by IP alone.

1. Choose **Discover**. Check the names and addresses, select the members,
   enter a fleet name such as **Alpha**, then choose **Save fleet**.
2. Choose **Connect fleet** if any members are disconnected. Each robot must
   already accept actions. Check the paths and spacing around every robot.
3. Pick a direction and a duration from 0.1 to 5 seconds. **Move fleet** sends
   the move at 30% speed. A typed command such as “Fleet Alpha, turn left for
   two seconds” opens the same review.

For voice control, enable **Remember on this PC** and **Voice movement** in
**Tools → Permissions** on each member with the same provider and model.
Start Conversation on one member. That robot supplies the microphone and
spoken replies. The conversation can continue with Studio minimized.

- “Fleet Alpha, status” reports the connection count.
- “Fleet Alpha, move forward for one second” requests one timed movement.
- “Fleet Alpha, rotate clockwise for two seconds” requests an in-place turn.
- “Fleet Alpha, stop” sends a robot stop to each member when Studio is listening.

The microphone pauses during movement. Use **Stop fleet move** or a key in
Studio to interrupt the current voice move. The Fleets panel also provides
**Stop fleet**, which requests a stop on every member. Check the physical
robots after stopping. A sent command does not confirm a physical stop.

The active member uses its current voice permission. Other members must have
saved approval for at least the requested duration. Studio checks each link
before sending motion and between short renewals. If one member fails a check,
Studio releases the current movement across the fleet. Delivery is independent
and a command can reach some robots before another one fails. There is no
synchronized start, collision avoidance, or formation planning. Directions
are relative to each robot. Arm motion, camera searches and following remain
individual controls.

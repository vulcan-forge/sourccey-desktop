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
On older hosts the first driver claims the full session. Desktop motion requires `actions_enabled`, an unclaimed or `lan` owner,
fresh observations and protocol-1 expiry/stop capabilities. A kiosk or cloud
owner keeps the desktop view-only until an explicit kiosk handover. Individual
base, lift and arm controls also require their reported readiness; arm steps need
normalized observed joints. Missing values remain unknown.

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

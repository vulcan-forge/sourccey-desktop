"""Single-worker motor leases. No motion is sent by connect/status/camera.

Every wire command expires on the host. Leases are never resumed after link loss.
Sequences fence delayed HTTP requests. Results acknowledge sending, not movement.
"""
import math
import time
import zmq

DIRECTIONS = {"forward": (1,0,0), "backward": (-1,0,0), "left": (0,1,0),
              "right": (0,-1,0), "turn_left": (0,0,1), "turn_right": (0,0,-1),
              "up": (0,0,0), "down": (0,0,0)}
JOINTS = ("shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper")


def component_available(control, part):
    drivers = control.get("drivers") or {}
    return isinstance(drivers, dict) and drivers.get(part) in (None, "lan")


class MotionControls:
    def __init__(self, proto, clock=time.monotonic):
        self.proto, self.clock = proto, clock

    def status(self, session):
        lease = session.get("motion")
        return {"active": bool(lease), "operation": lease["direction"] if lease else None,
                "expiresInMs": max(0, int((lease["deadline"]-self.clock())*1000)) if lease else 0,
                "lastSentAt": session.get("last_control_at")}

    def _send(self, session, values):
        msg = self.proto.SourcceyRobotAction(protocol_version=1)
        # A server clock sample from the latest observation tolerates computer/robot
        # clock offsets. Network delay only shortens this 300ms wire budget.
        telemetry = session.get("observation", {}).get("telemetry", {})
        host_time = telemetry.get("host_time_ms")
        if not isinstance(host_time, (int, float)) or not math.isfinite(host_time):
            raise ValueError("Host clock/capabilities unavailable; update the robot package.")
        # Use the least delayed recent sample. One large JPEG observed late
        # must not make every subsequent command look expired. No retries.
        now = self.clock()
        offset = max((value for at, value in session.get("clock_samples", ()) if 0 <= now-at < 2),
                     default=host_time-session["last_packet"]*1000)
        msg.expires_at_unix_ms = max(1, int(now*1000 + offset + 300))
        for key, value in values.items():
            msg.update_fields.append(key)
            if key in ("untorque_left", "untorque_right", "stop_motion"):
                setattr(msg, key, value)
            elif key == "z.pos":
                msg.base_target_position.z_pos = value
            elif key.endswith(".vel"):
                setattr(msg.base_target_velocity, key.split(".")[0]+"_vel", value)
            else:
                side, joint = key[:-4].split("_", 1)
                setattr(getattr(msg, side+"_arm_target_joints"), joint, value)
        session["commands"].send(msg.SerializeToString(), zmq.NOBLOCK)
        session["last_control_at"] = time.time()

    def stop(self, session):
        was_active = session.pop("motion", None)
        if was_active:
            try:
                values = {"x.vel": 0.0, "y.vel": 0.0, "theta.vel": 0.0}
                if was_active["direction"] in ("up", "down"):
                    values = {}
                    position = session.get("observation", {}).get("state", {}).get("z.pos")
                    if type(position) in (int, float) and math.isfinite(position):
                        values["z.pos"] = position
                if values:
                    self._send(session, values)
            except (ValueError, zmq.ZMQError):
                pass  # The independent host watchdog also stops on silence.

    def handle(self, session, command):
        if not isinstance(command, dict):
            raise ValueError("Invalid control request.")
        op = command.get("operation")
        if op == "release":
            self._sequence(session, command, stop=True)
            self.stop(session)
            return {"status": "released", "operation": "release", "actionsDisarmed": False}
        if op == "stop":
            # Emergency stop is always permitted on an established control socket.
            # Ordinary release carries sequence fencing and cannot cancel newer input.
            if "controllerId" in command:
                self._sequence(session, command, stop=True)
            session.pop("motion", None)
            self._send(session, {"stop_motion": True})
            return {"status": "sent", "operation": "stop"}
        if not session.get("command_ready") or not session.get("last_packet") or self.clock()-session["last_packet"] > .75:
            self.stop(session)
            raise ValueError("Fresh observations and a command handshake are required for movement.")
        host_control = session.get("observation", {}).get("telemetry", {}).get("control", {})
        if host_control.get("actions_enabled") is not True:
            raise ValueError("Start accepting actions on the robot before moving this robot.")
        if host_control.get("owner") not in (None, "lan"):
            raise ValueError("Another source owns control. Stop actions on the robot, then start accepting actions again.")
        caps = session.get("observation", {}).get("telemetry", {}).get("capabilities", {})
        if not caps.get("command_expiry") or not caps.get("stop_motion") or session.get("protocol_version") != 1:
            raise ValueError("Update the robot host before enabling movement.")
        self._sequence(session, command)
        if op == "drive":
            direction, speed, duration = command.get("direction"), command.get("speed", .2), command.get("durationMs", 350)
            if direction not in DIRECTIONS or type(speed) not in (int,float) or not math.isfinite(speed) or not .05 <= speed <= 1.0 or type(duration) is not int or not 100 <= duration <= 1000:
                raise ValueError("Choose a direction, speed 0.05–1.0 and duration 100–1000ms.")
            if not caps.get("lift_ready" if direction in ("up", "down") else "base_ready"):
                raise ValueError("Requested base/lift hardware is unavailable.")
            if not component_available(host_control, "lift" if direction in ("up", "down") else "base"):
                raise ValueError("Another driver is using this control.")
            previous = session.get("motion")
            if previous and previous["direction"] != direction:
                self.stop(session)
                previous = None
            session["motion"] = dict(controller=command["controllerId"], direction=direction,
                                     speed=speed, deadline=self.clock()+duration/1000, next_send=previous["next_send"] if previous else 0)
            self.tick(session)
            return {"status": "sent", "operation": "drive", "durationMs": duration, "direction": direction}
        if op == "servo":
            if self.clock()-session.get("last_servo", -100) < .15:
                raise ValueError("Wait briefly before the next servo step.")
            side, joint, delta = command.get("side"), command.get("joint"), command.get("delta")
            if side not in ("left", "right") or joint not in JOINTS or type(delta) not in (int,float) or not math.isfinite(delta) or not 0 < abs(delta) <= 5:
                raise ValueError("Choose an arm/joint and a nonzero step up to 5 normalized units.")
            if not component_available(host_control, side):
                raise ValueError("Another driver is using this arm.")
            arm = caps.get("arms", {}).get(side, {})
            if not arm.get("ready") or caps.get("joint_units") != "normalized":
                raise ValueError("Arm must be connected and calibrated in normalized units.")
            key = f"{side}_{joint}.pos"
            current = session["observation"]["state"].get(key)
            if type(current) not in (int,float) or not math.isfinite(current):
                raise ValueError("Fresh joint feedback is required.")
            target = max(0 if joint == "gripper" else -100, min(100, current+delta))
            self.stop(session)
            self._send(session, {key: target, "untorque_"+side: False})
            session["last_servo"] = self.clock()
            return {"status": "sent", "operation": "servo", "joint": key, "target": target,
                    "detail": "Command sent; confirm the reported position."}
        raise ValueError("Unknown control operation.")

    def _sequence(self, session, command, stop=False):
        controller, sequence = command.get("controllerId"), command.get("sequence")
        if not isinstance(controller, str) or not 1 <= len(controller) <= 100 or type(sequence) is not int or not 0 <= sequence < 2**53:
            raise ValueError("A controller ID and increasing sequence are required.")
        now = self.clock()
        seen = session.setdefault("controllers", {})
        # Keep tombstones for the session lifetime; at most 64 controllers per link.
        if controller not in seen and len(seen) >= 64:
            raise ValueError("Reconnect to clear retired controller sessions.")
        if sequence <= seen.get(controller, -1):
            raise ValueError("Outdated control request ignored.")
        seen[controller] = sequence
        lease = session.get("motion")
        if lease and lease["deadline"] > now and lease["controller"] != controller:
            raise ValueError("Another controller is moving this robot. Stop first.")

    def tick(self, session):
        lease = session.get("motion")
        if not lease:
            return
        now = self.clock()
        control = session.get("observation", {}).get("telemetry", {}).get("control", {})
        if control.get("actions_enabled") is not True or control.get("owner") not in (None, "lan"):
            self.stop(session)
            return
        if not component_available(control, "lift" if lease["direction"] in ("up", "down") else "base"):
            # Never send a release over a different driver's command.
            session.pop("motion", None)
            return
        if now >= lease["deadline"] or not session.get("command_ready") or not session.get("last_packet") or now-session["last_packet"] > .75:
            self.stop(session)
            return
        if now < lease["next_send"]:
            return
        direction, speed = lease["direction"], lease["speed"]
        values = dict(zip(("x.vel", "y.vel", "theta.vel"), [v*speed for v in DIRECTIONS[direction]]))
        if direction in ("up", "down"):
            position = session.get("observation", {}).get("state", {}).get("z.pos")
            if type(position) not in (int,float) or not math.isfinite(position):
                self.stop(session)
                return
            values = {"z.pos": max(-100, min(100, position + (2 if direction == "up" else -2)))}
        try:
            self._send(session, values)
        except (ValueError, zmq.ZMQError):
            self.stop(session)
            raise ValueError("Motor link unavailable; movement stopped.")
        lease["next_send"] = now+.05

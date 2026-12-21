"""Fixed Sourccey connection worker. Owns sockets and bounded, explicitly requested motor leases.

Uses SourcceyClient's PUSH/PULL transport, accepting version 0/1 observations.
Legacy observations have the same fields but omit protocol_version (reads as 0).
This compatibility applies only to observations, never to action serialization.
stdin/stdout are JSON lines controlled by the authenticated server, not a shell.
"""
import ipaddress
import base64
import json
import math
from pathlib import Path
import queue
import sys
import threading
import time

import zmq
from zmq.utils.monitor import parse_monitor_message

sys.path.insert(0, str(Path(__file__).parent / "robot-protocol"))
import sourccey_pb2
from robot_control import MotionControls

PREFERRED_PROTOCOL_VERSION = 1
SUPPORTED_OBSERVATION_VERSIONS = (PREFERRED_PROTOCOL_VERSION, 0)
CONNECT_TIMEOUT_SECONDS = 10
STALE_SECONDS = 10
MAX_CAMERA_BYTES = 1024 * 1024
CAMERA_FRESH_SECONDS = 2
context = zmq.Context()
requests = queue.Queue()
sessions = {}
motion = MotionControls(sourccey_pb2)


def emit(request_id, data=None, error=None):
    print(json.dumps({"id": request_id, "ok": error is None,
                      **({"data": data} if error is None else {"error": error})}, allow_nan=False), flush=True)


def read_requests():
    for line in sys.stdin:
        if len(line) > 4096:
            continue
        try:
            requests.put(json.loads(line))
        except ValueError:
            continue
    requests.put({"op": "shutdown"})


def close_session(ip):
    session = sessions.pop(ip, None)
    if session:
        motion.stop(session)
        for key in ("monitor", "observations", "commands"):
            session[key].close(linger=0)
    return session


def status(session):
    age = time.monotonic() - session["last_packet"] if session["last_packet"] else None
    connected = age is not None and age < STALE_SECONDS and session["command_ready"]
    capabilities = session.get("observation", {}).get("telemetry", {}).get("capabilities", {})
    host_control = session.get("observation", {}).get("telemetry", {}).get("control", {})
    commands_enabled = bool(host_control.get("actions_enabled") is True and host_control.get("owner") in (None, "lan") and connected and age <= .75 and session.get("protocol_version") == 1
                            and capabilities.get("command_expiry") and capabilities.get("stop_motion"))
    return {"ipAddress": session["ip"], "commandPort": session["command_port"],
            "observationPort": session["observation_port"],
            "status": "connecting" if session["pending"] else "connected" if connected else "stale",
            "mode": "manual-ready" if commands_enabled else "observation-only",
            "commandsEnabled": commands_enabled,
            "control": motion.status(session), "hostControl": host_control,
            "protocolVersion": session.get("protocol_version"),
            "invalidPackets": session.get("invalid_packets", 0),
            "lastObservationError": session.get("last_error"),
            "preferredProtocolVersion": PREFERRED_PROTOCOL_VERSION,
            "protocolSelection": ("awaiting-observation" if session.get("protocol_version") is None
                                  else "legacy-fallback" if session["protocol_version"] == 0 else "preferred"),
            "connectedAt": session.get("connected_at"), "lastObservationAt": session.get("last_at"),
            "observationAgeSeconds": round(age, 2) if age is not None else None,
            "observationsReceived": session["received"], "observation": session.get("observation")}


def parse_observation(packet):
    state = sourccey_pb2.SourcceyRobotState()
    state.ParseFromString(packet)
    if state.protocol_version not in SUPPORTED_OBSERVATION_VERSIONS:
        raise ValueError(f"Incompatible Sourccey protocol {state.protocol_version}; this observation client supports 0 and 1. Use matching host/client releases.")
    # An empty/unknown-only protobuf also decodes with version 0. It is not
    # evidence of a robot observation, even if its transport handshake succeeds.
    if not (any(state.HasField(field) for field in (
            "left_arm_joints", "right_arm_joints", "base_position", "base_velocity")) or state.cameras):
        raise ValueError("Invalid Sourccey observation: no robot state or camera fields.")
    joints = {}
    for arm in ("left", "right"):
        field = arm + "_arm_joints"
        if state.HasField(field):
            for key in ("shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"):
                value = float(getattr(getattr(state, field), key))
                if math.isfinite(value):
                    joints[f"{arm}_{key}.pos"] = value
    if state.HasField("base_position") and math.isfinite(state.base_position.z_pos):
        joints["z.pos"] = float(state.base_position.z_pos)
    if state.HasField("base_velocity"):
        for name in ("x", "y", "theta"):
            value = float(getattr(state.base_velocity, name + "_vel"))
            if math.isfinite(value):
                joints[name + ".vel"] = value
    telemetry = {}
    if state.telemetry_json and len(state.telemetry_json.encode()) <= 131072:
        try:
            candidate = json.loads(state.telemetry_json, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
            if isinstance(candidate, dict) and candidate.get("schema_version") == 1:
                telemetry = candidate
        except (ValueError, RecursionError):
            pass
    frames = {camera.name[:80]: bytes(camera.image_data) for camera in state.cameras[:16]
              if telemetry.get("cameras", {}).get(camera.name, {}).get("healthy", True)
              and 4 <= len(camera.image_data) <= MAX_CAMERA_BYTES
              and camera.image_data.startswith(b"\xff\xd8") and camera.image_data.endswith(b"\xff\xd9")}
    return state.protocol_version, {"state": joints, "cameras": [
        {"name": camera.name[:80], "jpegBytes": len(camera.image_data),
         "imageAvailable": camera.name[:80] in frames} for camera in state.cameras[:16]
    ], "telemetry": telemetry, "packetBytes": len(packet)}, frames


threading.Thread(target=read_requests, daemon=True).start()
try:
    running = True
    while running:
        # Drain a bounded batch so camera readers cannot starve incoming
        # telemetry, watchdog checks or the 50 ms drive renewals.
        for _ in range(6):
            if requests.empty():
                break
            request = requests.get()
            op, request_id = request.get("op"), request.get("id")
            try:
                if op == "shutdown":
                    running = False
                    break
                if op == "status":
                    emit(request_id, {"connections": [status(s) for s in sessions.values()]})
                    continue
                ip = request.get("ipAddress")
                address = ipaddress.IPv4Address(ip)
                if not (ip.startswith("10.") or ip.startswith("192.168.") or
                        address in ipaddress.IPv4Network("172.16.0.0/12")):
                    raise ValueError("Use a private robot IPv4 address.")
                if op == "control":
                    session = sessions.get(ip)
                    if not session:
                        raise ValueError("Connect to the robot first.")
                    emit(request_id, motion.handle(session, request.get("control")))
                    continue
                if op == "camera":
                    session = sessions.get(ip)
                    if not session or not session["last_packet"] or not session["command_ready"]:
                        raise ValueError("No active robot observation link.")
                    if time.monotonic() - session["last_packet"] > CAMERA_FRESH_SECONDS:
                        raise ValueError("Camera feed is stale. Waiting for fresh robot observations.")
                    camera = request.get("camera")
                    if not isinstance(camera, str) or not 1 <= len(camera) <= 80:
                        raise ValueError("Choose an advertised robot camera.")
                    frame = session.get("frames", {}).get(camera)
                    if frame is None:
                        raise ValueError("Camera has no available JPEG frame.")
                    emit(request_id, {"jpegBase64": base64.b64encode(frame).decode("ascii"),
                                      "observedAt": session["last_at"], "camera": camera})
                    continue
                if op == "disconnect":
                    old = close_session(ip)
                    if old and old["pending"]:
                        emit(old["pending"], error="Connection was cancelled.")
                    emit(request_id, {"ipAddress": ip, "status": "disconnected", "commandsEnabled": False})
                    continue
                if op != "connect":
                    raise ValueError("Unsupported robot operation.")
                for key in ("commandPort", "observationPort"):
                    if type(request.get(key)) is not int or not 1 <= request[key] <= 65535:
                        raise ValueError("Invalid advertised robot port.")
                old = sessions.get(ip)
                if old and status(old)["status"] == "connected":
                    emit(request_id, {"connection": status(old)})
                    continue
                if old and old["pending"]:
                    raise ValueError("This robot is already connecting.")
                close_session(ip)
                if len(sessions) >= 4:
                    raise ValueError("Disconnect a robot before opening another connection (maximum four).")
                commands, observations = context.socket(zmq.PUSH), context.socket(zmq.PULL)
                for sock in (commands, observations):
                    sock.setsockopt(zmq.LINGER, 0)
                    sock.setsockopt(zmq.IMMEDIATE, 1)
                    sock.setsockopt(zmq.SNDHWM, 2)
                    sock.setsockopt(zmq.RCVHWM, 2)
                    sock.setsockopt(zmq.MAXMSGSIZE, 16 * 1024 * 1024)
                    sock.setsockopt(zmq.RECONNECT_IVL_MAX, 1000)
                    sock.setsockopt(zmq.TCP_KEEPALIVE, 1)
                    sock.setsockopt(zmq.HEARTBEAT_IVL, 1500)
                    sock.setsockopt(zmq.HEARTBEAT_TIMEOUT, 5000)
                monitor = commands.get_monitor_socket(events=zmq.EVENT_HANDSHAKE_SUCCEEDED | zmq.EVENT_DISCONNECTED)
                sessions[ip] = {"ip": ip, "commands": commands, "observations": observations, "monitor": monitor,
                                "command_port": request["commandPort"], "observation_port": request["observationPort"],
                                "pending": request_id, "deadline": time.monotonic() + CONNECT_TIMEOUT_SECONDS,
                                "last_packet": None, "command_ready": False, "received": 0}
                commands.connect(f"tcp://{ip}:{request['commandPort']}")
                observations.connect(f"tcp://{ip}:{request['observationPort']}")
            except Exception as error:
                emit(request_id, error=str(error)[:300])
        for ip, session in list(sessions.items()):
            try:
                while session["monitor"].poll(0):
                    event = parse_monitor_message(session["monitor"].recv_multipart())
                    session["command_ready"] = event["event"] == zmq.EVENT_HANDSHAKE_SUCCEEDED
                    if not session["command_ready"]:
                        motion.stop(session)
                        session["last_packet"] = None
                        session.pop("clock_samples", None)
                # Drain complete messages explicitly, keeping only the latest state.
                # Small queues bound memory without relying on CONFLATE readiness.
                for _ in range(8):
                    try:
                        packet = session["observations"].recv(zmq.NOBLOCK)
                    except zmq.Again:
                        break
                    try:
                        version, observation, frames = parse_observation(packet)
                    except Exception as error:
                        if session["pending"]:
                            raise
                        session["invalid_packets"] = session.get("invalid_packets", 0) + 1
                        session["last_error"] = str(error)[:300]
                        if time.monotonic() - session.get("last_diagnostic", 0) > 10:
                            print(json.dumps({"code": "observation_error", "ipAddress": ip, "detail": str(error)[:300]}), file=sys.stderr, flush=True)
                            session["last_diagnostic"] = time.monotonic()
                        continue
                    now = time.monotonic()
                    host = observation["telemetry"].get("host_time_ms")
                    if type(host) in (int, float) and math.isfinite(host):
                        samples = [(at, offset) for at, offset in session.get("clock_samples", ()) if now-at < 2]
                        samples.append((now, host-now*1000))
                        session["clock_samples"] = samples[-64:]
                    session.update(protocol_version=version, observation=observation, frames=frames, last_packet=now,
                                   last_at=time.time(), received=session["received"] + 1, last_error=None)
                motion.tick(session)
                if session["pending"]:
                    if session["last_packet"] and session["command_ready"]:
                        request_id = session["pending"]
                        session.update(pending=None, connected_at=time.time())
                        emit(request_id, {"connection": status(session)})
                    elif time.monotonic() > session["deadline"]:
                        missing = []
                        if not session["command_ready"]:
                            missing.append(f"command handshake on port {session['command_port']}")
                        if not session["last_packet"]:
                            missing.append(f"observations on port {session['observation_port']}")
                        raise ValueError(f"No verified Sourccey connection within {CONNECT_TIMEOUT_SECONDS} seconds: waiting for " + " and ".join(missing) + ". Check the robot host and network.")
            except Exception as error:
                pending = session["pending"]
                if pending:
                    close_session(ip)
                    emit(pending, error=str(error)[:300])
                else:
                    # Established links survive temporary transport errors. ZMQ
                    # reconnects its sockets; the server can re-probe if stale.
                    session["last_error"] = str(error)[:300]
                    if time.monotonic() - session.get("last_diagnostic", 0) > 10:
                        print(json.dumps({"code": "observation_error", "ipAddress": ip, "detail": str(error)[:300]}), file=sys.stderr, flush=True)
                        session["last_diagnostic"] = time.monotonic()
        if requests.empty():
            time.sleep(0.01)
finally:
    for ip in list(sessions):
        close_session(ip)
    context.term()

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
import uuid

import zmq
from zmq.utils.monitor import parse_monitor_message

sys.path.insert(0, str(Path(__file__).parent / "robot-protocol"))
import sourccey_pb2
from robot_control import MotionControls

PREFERRED_PROTOCOL_VERSION = 1
SUPPORTED_OBSERVATION_VERSIONS = (PREFERRED_PROTOCOL_VERSION, 0)
CONNECT_TIMEOUT_SECONDS = 10
OBSERVATION_FRESH = .75
SILENT_LINK_SECONDS = 10
MAX_CAMERA_BYTES = 1024 * 1024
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


CHANNELS = {"command": ("commands", zmq.PUSH), "observation": ("observations", zmq.PULL)}


def event(session, channel, reason):
    session["link_events"] += 1
    session["last_link_event"] = {"channel": channel, "reason": reason, "at": time.time(),
                                  "number": session["link_events"]}
    if reason != "handshake":
        session["last_interruption"] = session["last_link_event"]


def interrupt(session):
    # Fence even a brief outage that begins and ends between two UI polls.
    motion.stop(session)
    session["epoch"] = uuid.uuid4().hex
    session["needs_sample"] = True
    session.pop("frames", None)
    session.pop("frame_times", None)


def close_channel(session, channel):
    for key in (channel + "_monitor", CHANNELS[channel][0]):
        sock = session.pop(key, None)
        if sock is not None:
            sock.close(linger=0)


def open_channel(session, channel):
    name, kind = CHANNELS[channel]
    close_channel(session, channel)
    session[channel + "_ready"] = False
    session[channel + "_opened"] = time.monotonic()
    sock = session[name] = context.socket(kind)
    for option, value in ((zmq.LINGER, 0), (zmq.IMMEDIATE, 1), (zmq.SNDHWM, 2),
                          (zmq.RCVHWM, 2), (zmq.MAXMSGSIZE, 16 * 1024 * 1024),
                          (zmq.RECONNECT_IVL_MAX, 1000), (zmq.TCP_KEEPALIVE, 1),
                          (zmq.HEARTBEAT_IVL, 1500), (zmq.HEARTBEAT_TIMEOUT, 5000)):
        sock.setsockopt(option, value)
    session[channel + "_monitor"] = sock.get_monitor_socket(
        events=zmq.EVENT_HANDSHAKE_SUCCEEDED | zmq.EVENT_DISCONNECTED)
    try:
        sock.connect(f"tcp://{session['ip']}:{session[channel + '_port']}")
    except zmq.ZMQError:
        close_channel(session, channel)
        raise


def service_links(session):
    for channel in CHANNELS:
        monitor = session.get(channel + "_monitor")
        if monitor is None:
            if time.monotonic() - session[channel + "_opened"] >= 1:
                open_channel(session, channel)
            continue
        while monitor.poll(0):
            connected = parse_monitor_message(monitor.recv_multipart())["event"] == zmq.EVENT_HANDSHAKE_SUCCEEDED
            session[channel + "_ready"] = connected
            event(session, channel, "handshake" if connected else "disconnected")
            if connected:
                session[channel + "_opened"] = time.monotonic()
            else:
                interrupt(session)
                if channel == "observation":
                    session["last_packet"] = None
                    session.pop("clock_samples", None)
    now = time.monotonic()
    last = session["last_packet"]
    if last and now - last > OBSERVATION_FRESH and not session["needs_sample"]:
        interrupt(session)
        event(session, "observation", "sample_gap")
        session["last_interruption"]["gapMs"] = round((now - last) * 1000)
    # ZMQ owns TCP retries. Only rebuild a handshaken but silent PULL,
    # never a healthy PUSH or a channel already trying to reconnect.
    if (not session["pending"] and session["observation_ready"] and
            now - max(session["observation_opened"], last or 0) >= SILENT_LINK_SECONDS):
        event(session, "observation", "silent_reset")
        session["last_packet"] = None
        session.pop("clock_samples", None)
        open_channel(session, "observation")


def close_session(ip):
    session = sessions.pop(ip, None)
    if session:
        motion.stop(session)
        for channel in CHANNELS:
            close_channel(session, channel)
    return session


def status(session, joint_feedback=False):
    age = time.monotonic() - session["last_packet"] if session["last_packet"] else None
    observing = session["observation_ready"] and age is not None and age <= OBSERVATION_FRESH
    connected = observing and session["command_ready"] and not session["needs_sample"]
    capabilities = session.get("observation", {}).get("telemetry", {}).get("capabilities", {})
    host_control = session.get("observation", {}).get("telemetry", {}).get("control", {})
    commands_enabled = bool(host_control.get("actions_enabled") is True and host_control.get("owner") in (None, "lan") and connected and session.get("protocol_version") == 1
                            and capabilities.get("command_expiry") and capabilities.get("stop_motion"))
    observation = session.get("observation")
    if joint_feedback and observation:
        # Don't send LiDAR scans over IPC at servo frequency. Build a view,
        # leaving the worker's full observation intact for the next viewer.
        telemetry = observation["telemetry"]
        observation = {**observation, "telemetry": {
            key: telemetry[key] for key in ("control", "capabilities", "host_time_ms", "schema_version")
            if key in telemetry
        }}
    return {"ipAddress": session["ip"], "commandPort": session["command_port"],
            "observationPort": session["observation_port"],
            "status": "connecting" if session["pending"] else "connected" if connected else "stale",
            "jointStreaming": True, "jointTargets": True, "jointWaypoints": True, "commandReady": session["command_ready"], "observationsFresh": observing,
            "observationReady": session["observation_ready"], "linkEpoch": session["epoch"],
            "lastLinkEvent": session.get("last_link_event"),
            "lastInterruption": session.get("last_interruption"),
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
            "observationsReceived": session["received"], "observation": observation}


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
    ], "telemetry": telemetry, "packetBytes": len(packet), "interleavedVideo": state.interleaved_video}, frames


def merge_video(session, observation, frames, now):
    # A partial packet refreshes only the JPEGs it contains. Never extend
    # a cached image's lifetime just because another camera sent a frame.
    telemetry = observation["telemetry"]
    video = telemetry.get("video", {})
    health = telemetry.get("cameras", {})
    partial = observation["interleavedVideo"]
    times = {}
    for name in list(frames):
        info = video.get(name, {})
        age = info.get("age_ms", 0)
        if (info.get("healthy") is False or type(age) not in (int, float)
                or not 0 <= age < 500):
            del frames[name]
        else:
            times[name] = now - age / 1000
    if partial:
        for name, stamp in session.get("frame_times", {}).items():
            if (len(frames) < 16 and name not in frames and 0 <= now - stamp < .5
                    and video.get(name, {}).get("healthy") is True
                    and health.get(name, {}).get("healthy") is not False):
                frames[name] = session["frames"][name]
                times[name] = stamp
    if partial or video:
        observation["cameras"] = [
            {"name": name, "jpegBytes": len(image), "imageAvailable": True}
            for name, image in frames.items()
        ]
    session["frame_times"] = times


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
                    address = request.get("ipAddress")
                    compact = request.get("jointFeedback") is True
                    emit(request_id, {"connections": [
                        status(s, compact) for s in sessions.values()
                        if address is None or address == s["ip"]
                    ]})
                    continue
                ip = request.get("ipAddress")
                address = ipaddress.IPv4Address(ip)
                if not (ip.startswith("10.") or ip.startswith("192.168.") or
                        address in ipaddress.IPv4Network("172.16.0.0/12")):
                    raise ValueError("Use a private robot IPv4 address.")
                if op == "suspend":
                    if ip in sessions:
                        interrupt(sessions[ip])
                        event(sessions[ip], "workspace", "detached")
                    emit(request_id, {"status": "suspended"})
                    continue
                if op == "control":
                    session = sessions.get(ip)
                    if not session:
                        raise ValueError("Connect to the robot first.")
                    control = request.get("control")
                    if isinstance(control, dict) and control.get("operation") in ("drive", "servo"):
                        service_links(session)
                        if control.get("operation") == "servo":
                            submitted = request.get("submittedAtMs")
                            if submitted is not None and (
                                    type(submitted) is not int or not 0 <= time.time() * 1000 - submitted < 220):
                                raise ValueError("Joint input expired. Press again to move.")
                            if not session["last_packet"] or time.monotonic() - session["last_packet"] >= .22:
                                raise ValueError("Waiting for fresh joint positions. Press again to move.")
                        if control.get("linkEpoch", session["epoch"]) != session["epoch"]:
                            raise ValueError("Link recovered. Press again to move.")
                        if session["needs_sample"]:
                            raise ValueError("Fresh observations are required before moving.")
                    emit(request_id, motion.handle(session, control))
                    continue
                if op == "camera":
                    session = sessions.get(ip)
                    if not session or not session["last_packet"] or not session["observation_ready"]:
                        raise ValueError("No active robot observation link.")
                    if time.monotonic() - session["last_packet"] > OBSERVATION_FRESH:
                        raise ValueError("Camera feed is stale. Waiting for fresh robot observations.")
                    camera = request.get("camera")
                    if not isinstance(camera, str) or not 1 <= len(camera) <= 80:
                        raise ValueError("Choose an advertised robot camera.")
                    frame = session.get("frames", {}).get(camera)
                    stamp = session.get("frame_times", {}).get(camera, 0)
                    if frame is None or time.monotonic() - stamp >= .5:
                        raise ValueError("Camera has no available JPEG frame.")
                    emit(request_id, {"jpegBase64": base64.b64encode(frame).decode("ascii"),
                                      "observedAt": time.time() - (time.monotonic() - stamp), "camera": camera})
                    continue
                if op == "disconnect":
                    old = close_session(ip)
                    if old and old["pending"]:
                        emit(old["pending"], error="Connection was cancelled.")
                    emit(request_id, {"ipAddress": ip, "status": "disconnected", "commandsEnabled": False})
                    continue
                if op not in ("connect", "restore"):
                    raise ValueError("Unsupported robot operation.")
                for key in ("commandPort", "observationPort"):
                    if type(request.get(key)) is not int or not 1 <= request[key] <= 65535:
                        raise ValueError("Invalid advertised robot port.")
                old = sessions.get(ip)
                if old:
                    if (old["command_port"], old["observation_port"]) != (request["commandPort"], request["observationPort"]):
                        raise ValueError("Robot ports changed. Disconnect before selecting the new endpoint.")
                    if op == "restore" or status(old)["status"] == "connected":
                        emit(request_id, {"connection": status(old)})
                        continue
                    if old["pending"]:
                        raise ValueError("This robot is already connecting.")
                    # A manual retry verifies the existing sockets without tearing them down.
                    old.update(pending=request_id, deadline=time.monotonic() + CONNECT_TIMEOUT_SECONDS)
                    continue
                if len(sessions) >= 4:
                    raise ValueError("Disconnect a robot before opening another connection (maximum four).")
                session = sessions[ip] = {
                    "ip": ip, "command_port": request["commandPort"], "observation_port": request["observationPort"],
                    "pending": request_id if op == "connect" else None, "deadline": time.monotonic() + CONNECT_TIMEOUT_SECONDS,
                    "last_packet": None, "received": 0, "epoch": uuid.uuid4().hex, "needs_sample": True,
                    "link_events": 0, "established": op == "restore"}
                try:
                    for channel in CHANNELS:
                        open_channel(session, channel)
                except Exception:
                    close_session(ip)
                    raise
                if op == "restore":
                    event(session, "worker", "restored")
                    emit(request_id, {"connection": status(session)})
            except Exception as error:
                emit(request_id, error=str(error)[:300])
        for ip, session in list(sessions.items()):
            try:
                service_links(session)
                # Drain complete messages explicitly, keeping only the latest state.
                # Small queues bound memory without relying on CONFLATE readiness.
                for _ in range(8 if session["observation_ready"] else 0):
                    try:
                        packet = session["observations"].recv(zmq.NOBLOCK)
                    except zmq.Again:
                        break
                    try:
                        version, observation, frames = parse_observation(packet)
                        merge_video(session, observation, frames, time.monotonic())
                    except Exception as error:
                        if session["pending"] and not session["established"]:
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
                    interruption = session.get("last_interruption")
                    if (session["last_packet"] and session["needs_sample"] and interruption
                            and interruption["reason"] == "sample_gap"):
                        interruption["gapMs"] = round((now - session["last_packet"]) * 1000)
                    if session["command_ready"]:
                        session["needs_sample"] = False
                    if not session.get("connected_at") and session["command_ready"]:
                        session["connected_at"] = time.time()
                    session.update(protocol_version=version, observation=observation, frames=frames, last_packet=now,
                                   last_at=time.time(), received=session["received"] + 1, last_error=None)
                motion.tick(session)
                if session["pending"]:
                    if not session["needs_sample"] and session["command_ready"] and session["last_packet"]:
                        request_id = session["pending"]
                        session.update(pending=None, established=True)
                        emit(request_id, {"connection": status(session)})
                    elif time.monotonic() > session["deadline"]:
                        missing = []
                        if not session["command_ready"]:
                            missing.append(f"command handshake on port {session['command_port']}")
                        if not session["last_packet"] or session["needs_sample"]:
                            missing.append(f"observations on port {session['observation_port']}")
                        raise ValueError(f"No verified Sourccey connection within {CONNECT_TIMEOUT_SECONDS} seconds: waiting for " + " and ".join(missing) + ". Check the robot host and network.")
            except Exception as error:
                pending = session["pending"]
                if pending:
                    if session["established"]:
                        session["pending"] = None
                    else:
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

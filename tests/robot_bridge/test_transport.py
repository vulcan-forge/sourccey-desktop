"""Protocol integration tests. Only a local simulated host is used; no robot drivers."""
import base64
import json
import queue
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
import zmq

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/robot_bridge/robot-protocol"))
import sourccey_pb2 as proto


def local_ip():
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("10.255.255.255", 1))  # Routing lookup only; no datagram is sent.
        return sock.getsockname()[0]
    finally:
        sock.close()


class Host:
    def __init__(self, version=1):
        self.ip = local_ip()
        self.version = version
        self.running = True
        self.paused = False
        self.delay_ms = 0
        self.actions = []
        self.control = {"actions_enabled": True, "owner": None}
        self.ready = threading.Event()
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()
        assert self.ready.wait(3)

    def loop(self):
        context = zmq.Context()
        command = context.socket(zmq.PULL)
        observation = context.socket(zmq.PUSH)
        for sock in (command, observation):
            sock.setsockopt(zmq.LINGER, 0)
        self.command_port = command.bind_to_random_port(f"tcp://{self.ip}")
        self.observation_port = observation.bind_to_random_port(f"tcp://{self.ip}")
        self.ready.set()
        while self.running:
            while command.poll(0):
                action = proto.SourcceyRobotAction()
                action.ParseFromString(command.recv())
                self.actions.append(action)
            if not self.paused:
                state = proto.SourcceyRobotState(protocol_version=self.version)
                state.left_arm_joints.shoulder_pan = 12.5
                state.base_position.z_pos = 20
                state.telemetry_json = json.dumps({"schema_version": 1, "control": self.control, "host_time_ms": int(time.time()*1000) - self.delay_ms, "capabilities": {
                    "command_expiry": True, "stop_motion": True, "base_ready": True, "lift_ready": True,
                    "joint_units": "normalized", "arms": {"left": {"ready": True}}},
                    "imu": {"temperature_c": 24}, "lidar": {"scan": {"points": [[90, 2, 100]]}}})
                state.cameras.add(name="front", image_data=b"\xff\xd8\xff\xd9")
                try:
                    observation.send(state.SerializeToString(), zmq.NOBLOCK)
                except zmq.Again:
                    pass
            time.sleep(.015)
        command.close()
        observation.close()
        context.term()

    def close(self):
        self.running = False
        self.thread.join(3)


class Worker:
    def __init__(self):
        self.process = subprocess.Popen([sys.executable, "-u", "-B", str(ROOT / "scripts/robot_bridge/worker.py")],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.responses = queue.Queue()
        self.reader = threading.Thread(target=lambda: [self.responses.put(json.loads(line)) for line in self.process.stdout], daemon=True)
        self.reader.start()
        self.sequence = 0

    def request(self, op, **args):
        self.sequence += 1
        self.process.stdin.write(json.dumps({"id": str(self.sequence), "op": op, **args}) + "\n")
        self.process.stdin.flush()
        result = self.responses.get(timeout=15)
        assert result["id"] == str(self.sequence)
        return result

    def connect(self, host):
        return self.request("connect", ipAddress=host.ip, commandPort=host.command_port, observationPort=host.observation_port)

    def close(self):
        try:
            self.process.stdin.close()
            self.process.wait(timeout=5)
        except (BrokenPipeError, subprocess.TimeoutExpired):
            self.process.kill()
            self.process.wait()


@pytest.fixture
def pair():
    host, worker = Host(), Worker()
    try:
        assert worker.connect(host)["ok"]
        yield host, worker
    finally:
        worker.close()
        host.close()


def test_observations_camera_and_sensors_work_without_lerobot(pair):
    host, worker = pair
    status = worker.request("status")["data"]["connections"][0]
    assert status["status"] == "connected"
    assert status["observation"]["state"]["left_shoulder_pan.pos"] == 12.5
    assert status["observation"]["telemetry"]["imu"]["temperature_c"] == 24
    assert status["observation"]["telemetry"]["lidar"]["scan"]["points"]
    frame = worker.request("camera", ipAddress=host.ip, camera="front")
    assert base64.b64decode(frame["data"]["jpegBase64"]) == b"\xff\xd8\xff\xd9"
    assert host.actions == []  # Connect and reads never move the robot.


@pytest.mark.parametrize("speed", [0.2, 0.8, 0.9, 1.0])
def test_movement_has_wire_expiry_and_automatically_stops(pair, speed):
    host, worker = pair
    response = worker.request("control", ipAddress=host.ip, control={"operation": "drive", "direction": "forward", "speed": speed, "durationMs": 200, "controllerId": "test", "sequence": 1})
    assert response["ok"]
    time.sleep(.4)
    assert any(action.base_target_velocity.x_vel == pytest.approx(speed) for action in host.actions)
    assert all(action.expires_at_unix_ms > 0 for action in host.actions)
    assert not any(action.stop_motion for action in host.actions)
    assert any(action.base_target_velocity.x_vel == 0 for action in host.actions)
    assert worker.request("status")["data"]["connections"][0]["control"]["active"] is False


def test_stale_observations_and_late_commands_cannot_resume_movement(pair):
    host, worker = pair
    host.paused = True
    time.sleep(.9)
    stale = worker.request("control", ipAddress=host.ip, control={"operation": "drive", "direction": "forward", "controllerId": "stale", "sequence": 1})
    assert not stale["ok"]
    assert "Fresh observations" in stale["error"]
    host.paused = False
    time.sleep(.1)
    assert host.actions == []


def test_joint_steps_and_controller_sequences_are_validated(pair):
    host, worker = pair
    args = {"operation": "servo", "side": "left", "joint": "shoulder_pan", "delta": 1, "controllerId": "joint", "sequence": 1}
    assert worker.request("control", ipAddress=host.ip, control=args)["ok"]
    time.sleep(.2)
    assert any(action.left_arm_target_joints.shoulder_pan == 13.5 for action in host.actions)
    assert not worker.request("control", ipAddress=host.ip, control=args)["ok"]
    oversized = {**args, "sequence": 2, "delta": 6}
    assert not worker.request("control", ipAddress=host.ip, control=oversized)["ok"]


def test_legacy_observations_remain_visible_but_do_not_enable_motion():
    host, worker = Host(version=0), Worker()
    try:
        assert worker.connect(host)["ok"]
        status = worker.request("status")["data"]["connections"][0]
        assert status["protocolSelection"] == "legacy-fallback"
        assert status["commandsEnabled"] is False
        result = worker.request("control", ipAddress=host.ip, control={"operation": "drive", "direction": "forward", "controllerId": "legacy", "sequence": 1})
        assert not result["ok"]
        assert host.actions == []
    finally:
        worker.close()
        host.close()


def test_release_fences_old_renewals_and_stop_explicitly_disarms(pair):
    host, worker = pair
    drive = {"operation": "drive", "direction": "forward", "durationMs": 350, "controllerId": "hold", "sequence": 1}
    assert worker.request("control", ipAddress=host.ip, control=drive)["ok"]
    assert worker.request("control", ipAddress=host.ip, control={"operation": "release", "controllerId": "hold", "sequence": 3})["ok"]
    assert not worker.request("control", ipAddress=host.ip, control={**drive, "sequence": 2})["ok"]
    time.sleep(.1)
    assert not any(a.stop_motion for a in host.actions)
    assert worker.request("control", ipAddress=host.ip, control={**drive, "sequence": 4})["ok"]
    assert worker.request("control", ipAddress=host.ip, control={"operation": "stop"})["ok"]
    time.sleep(.1)
    assert any(a.stop_motion for a in host.actions)


def test_disabled_actions_and_other_owner_keep_observations_visible(pair):
    host, worker = pair
    for control in [{"actions_enabled": False, "owner": None}, {"actions_enabled": True, "owner": "cloud"}]:
        host.control = control
        time.sleep(.1)
        status = worker.request("status")["data"]["connections"][0]
        assert status["observation"]["state"]["left_shoulder_pan.pos"] == 12.5
        assert not status["commandsEnabled"]
        assert not worker.request("control", ipAddress=host.ip, control={"operation": "drive", "direction": "forward", "controllerId": "other", "sequence": 1})["ok"]
    assert host.actions == []

def test_one_delayed_camera_frame_does_not_expire_new_input(pair):
    host, worker = pair
    host.delay_ms = 360
    time.sleep(.12)
    start = int(time.time()*1000)
    result = worker.request("control", ipAddress=host.ip, control={
        "operation":"drive","direction":"forward","controllerId":"delay","sequence":1,"durationMs":150})
    assert result["ok"]
    time.sleep(.28)
    assert host.actions
    assert start < host.actions[0].expires_at_unix_ms <= start + 500
    assert worker.request("status")["data"]["connections"][0]["status"] == "connected"


def test_observation_pause_drops_hold_without_dropping_session(pair):
    host, worker = pair
    args = {"operation":"drive","direction":"forward","controllerId":"gap","sequence":1,"durationMs":1000}
    assert worker.request("control", ipAddress=host.ip, control=args)["ok"]
    host.paused = True
    time.sleep(1.05)
    host.paused = False
    time.sleep(.18)
    status = worker.request("status")["data"]["connections"][0]
    assert status["commandsEnabled"] and not status["control"]["active"]
    assert host.actions[-1].base_target_velocity.x_vel == 0
    assert worker.request("control", ipAddress=host.ip, control={**args,"sequence":2})["ok"]

def test_web_base_lease_allows_only_unrelated_desktop_parts(pair):
    host, worker = pair
    host.control["drivers"] = {"base":"cloud"}
    time.sleep(.15)
    args = {"operation":"drive","direction":"forward","controllerId":"busy","sequence":1}
    assert not worker.request("control", ipAddress=host.ip, control=args)["ok"]
    assert not host.actions
    assert worker.request("control", ipAddress=host.ip, control={**args,"sequence":2,"direction":"up"})["ok"]
    time.sleep(.12)
    assert host.actions and all(list(action.update_fields)==["z.pos"] for action in host.actions)
    assert worker.request("status")["data"]["connections"][0]["commandsEnabled"]

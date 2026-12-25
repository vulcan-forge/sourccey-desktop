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
    def __init__(self, version=3):
        self.ip = local_ip()
        self.version = version
        self.running = True
        self.paused = False
        self.drop_command = False
        self.drop_observation = False
        self.delay_ms = 0
        self.rotate = False
        self.front_ok = True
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
            if self.drop_command and command is not None:
                command.close(linger=0)
                command = None
            elif not self.drop_command and command is None:
                command = context.socket(zmq.PULL)
                command.bind(f"tcp://{self.ip}:{self.command_port}")
            if self.drop_observation and observation is not None:
                observation.close(linger=0)
                observation = None
            elif not self.drop_observation and observation is None:
                observation = context.socket(zmq.PUSH)
                observation.bind(f"tcp://{self.ip}:{self.observation_port}")
            while command is not None and command.poll(0):
                action = proto.SourcceyRobotAction()
                action.ParseFromString(command.recv())
                self.actions.append(action)
            if not self.paused and observation is not None:
                state = proto.SourcceyRobotState(protocol_version=self.version)
                state.left_arm_joints.shoulder_pan = 12.5
                state.right_arm_joints.shoulder_pan = 12.5
                state.base_position.z_pos = 20
                state.telemetry_json = json.dumps({"schema_version": 1, "control": self.control, "host_time_ms": int(time.time()*1000) - self.delay_ms, "capabilities": {
                    "command_expiry": True, "stop_motion": True, "base_ready": True, "lift_ready": True,
                    "joint_units": "normalized", "arms": {"left": {"ready": True}, "right": {"ready": True}}},
                    "imu": {"temperature_c": 24}, "lidar": {"scan": {"points": [[90, 2, 100]]}}})
                if self.rotate:
                    state.interleaved_video = True
                    telemetry = json.loads(state.telemetry_json)
                    telemetry["capabilities"]["joint_feedback"] = True
                    telemetry["video"] = {"front": {"healthy": self.front_ok}, "wrist": {"healthy": True}}
                    state.telemetry_json = json.dumps(telemetry)
                state.cameras.add(name="wrist" if self.rotate else "front", image_data=b"\xff\xd8\xff\xd9")
                try:
                    observation.send(state.SerializeToString(), zmq.NOBLOCK)
                except zmq.Again:
                    pass
            time.sleep(.015)
        for sock in (command, observation):
            if sock is not None:
                sock.close(linger=0)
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
    compact = worker.request("status", ipAddress=host.ip, jointFeedback=True)["data"]["connections"][0]
    assert compact["linkEpoch"] == status["linkEpoch"]
    assert compact["observation"]["state"] == status["observation"]["state"]
    assert compact["commandsEnabled"] == status["commandsEnabled"]
    assert "lidar" not in compact["observation"]["telemetry"]
    assert worker.request("status")["data"]["connections"][0]["observation"]["telemetry"]["lidar"]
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


def test_single_approved_second_renews_then_releases_without_another_request(pair):
    host, worker = pair
    command = {"operation": "drive", "direction": "forward", "speed": .9, "durationMs": 1000,
               "controllerId": "desktop-fixture", "sequence": 1}
    assert worker.request("control", ipAddress=host.ip, control=command)["ok"]
    time.sleep(.68)
    assert worker.request("status")["data"]["connections"][0]["control"]["active"]
    assert len(host.actions) > 2
    assert all(a.base_target_velocity.x_vel == pytest.approx(.9) for a in host.actions)
    time.sleep(.55)
    assert not worker.request("status")["data"]["connections"][0]["control"]["active"]
    assert host.actions[-1].base_target_velocity.x_vel == 0
    assert all(a.expires_at_unix_ms > 0 for a in host.actions)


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
    assert not host.actions[-1].prefer_joint_feedback
    assert not worker.request("control", ipAddress=host.ip, control=args)["ok"]
    for sequence, delta in enumerate((0.1, -10, 10), 2):
        assert worker.request("control", ipAddress=host.ip, control={**args,"sequence":sequence,"delta":delta})["ok"]
        time.sleep(.2)
        msg = host.actions[-1]
        assert msg.left_arm_target_joints.shoulder_pan == pytest.approx(12.5 + delta)
        assert set(msg.update_fields) == {"left_shoulder_pan.pos", "untorque_left"}
        assert not msg.untorque_left
    oversized = {**args, "sequence": 5, "delta": 10.1}
    assert not worker.request("control", ipAddress=host.ip, control=oversized)["ok"]


@pytest.mark.parametrize("version", [0, 1, 2, 4])
def test_mismatched_coordinates_cannot_connect_or_move(version):
    host, worker = Host(version=version), Worker()
    try:
        result = worker.connect(host)
        assert not result["ok"] and "requires protocol 3" in result["error"]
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

def test_disarmed_host_rejection_is_reported_without_sending_step(pair):
    host, worker = pair
    host.control = {"actions_enabled": False, "owner": None,
                    "error": "Robot rejected command. Start a new control session."}
    time.sleep(.15)
    result = worker.request("control", ipAddress=host.ip, control={
        "operation": "servo", "controllerId": "arm", "sequence": 1,
        "side": "right", "joint": "shoulder_lift", "target": 98, "jogDirection": -1})
    assert not result["ok"] and "Robot rejected command" in result["error"]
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
    before = worker.request("status")["data"]["connections"][0]
    host.paused = True
    time.sleep(1.05)
    host.paused = False
    time.sleep(.18)
    status = worker.request("status")["data"]["connections"][0]
    assert status["commandsEnabled"] and not status["control"]["active"]
    assert status["linkEpoch"] != before["linkEpoch"]
    assert status["connectedAt"] == before["connectedAt"]
    assert status["transportEpoch"] == before["transportEpoch"]
    assert status["lastInterruption"]["reason"] == "sample_gap"
    assert status["lastInterruption"]["gapMs"] >= 750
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


@pytest.mark.parametrize("direction,expected", [("up",27),("down",13)])
def test_lift_ignores_wheel_speed_and_releases_at_reported_position(pair, direction, expected):
    host, worker = pair
    args = {"operation":"drive","controllerId":"manual","direction":direction}
    for i, speed in enumerate((.8,.9,1.0),1):
        assert worker.request("control", ipAddress=host.ip, control={**args,"speed":speed,"sequence":i})["ok"]
        time.sleep(.12)
        assert host.actions[-1].base_target_position.z_pos == expected
    assert worker.request("control", ipAddress=host.ip, control={"controllerId":"manual","sequence":4,"operation":"release"})["ok"]
    time.sleep(.1)
    assert host.actions[-1].base_target_position.z_pos == 20
    assert all(list(a.update_fields) == ["z.pos"] for a in host.actions)


def await_status(worker, predicate, timeout=4):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        status = worker.request("status")["data"]["connections"][0]
        if predicate(status):
            return status
        time.sleep(.03)
    pytest.fail(f"Transport state never reached: {status}")


@pytest.mark.parametrize("channel", ["command", "observation"])
def test_one_socket_failure_keeps_other_link_and_fences_input(pair, channel):
    host, worker = pair
    original = await_status(worker, lambda s: s["commandsEnabled"])
    drive = dict(operation="drive", direction="forward", speed=.9, controllerId="manual",
                 linkEpoch=original["linkEpoch"], sequence=1, durationMs=1000)
    assert worker.request("control", ipAddress=host.ip, control=drive)["ok"]
    setattr(host, "drop_" + channel, True)
    down = await_status(worker, lambda s: not s[channel+"Ready"])
    assert not down["commandsEnabled"] and not down["control"]["active"]
    assert down["lastInterruption"]["channel"] == channel
    frame = worker.request("camera", ipAddress=host.ip, camera="front")
    if channel == "command":
        assert down["observationsFresh"] and frame["ok"]
        await_status(worker, lambda s: s["observationsReceived"] > down["observationsReceived"] + 5)
    else:
        assert down["commandReady"] and not frame["ok"]
    setattr(host, "drop_" + channel, False)
    restored = await_status(worker, lambda s: s["commandsEnabled"])
    assert restored["connectedAt"] == original["connectedAt"]
    assert restored["observationsReceived"] > original["observationsReceived"]
    assert restored["linkEpoch"] != original["linkEpoch"]
    assert restored["transportEpoch"] != original["transportEpoch"]
    assert not restored["control"]["active"]
    assert not worker.request("control", ipAddress=host.ip, control=dict(drive, sequence=2))["ok"]
    time.sleep(.08)
    count = len(host.actions)
    time.sleep(.2)
    assert len(host.actions) == count
    assert worker.request("control", ipAddress=host.ip, control=dict(
        drive, linkEpoch=restored["linkEpoch"], sequence=3))["ok"]


def test_workspace_detach_releases_motion_but_retains_camera_and_session(pair):
    host, worker = pair
    before = await_status(worker, lambda s: s["commandsEnabled"])
    drive = dict(operation="drive", direction="forward", controllerId="hold",
                 linkEpoch=before["linkEpoch"], sequence=1, durationMs=1000)
    assert worker.request("control", ipAddress=host.ip, control=drive)["ok"]
    assert worker.request("suspend", ipAddress=host.ip)["ok"]
    after = await_status(worker, lambda s: s["commandsEnabled"])
    assert before["connectedAt"] == after["connectedAt"]
    assert not after["control"]["active"]
    assert after["lastInterruption"]["reason"] == "detached"
    assert worker.request("camera", ipAddress=host.ip, camera="front")["ok"]
    assert not worker.request("control", ipAddress=host.ip, control=dict(drive, sequence=2))["ok"]
    assert worker.request("disconnect", ipAddress=host.ip)["ok"]
    assert worker.request("status")["data"]["connections"] == []


def test_silent_observation_socket_repairs_without_replacing_command_socket(pair):
    host, worker = pair
    initial = await_status(worker, lambda s: s["commandsEnabled"])
    host.paused = True
    stalled = await_status(worker, lambda s: s["status"] == "stale")
    assert stalled["commandReady"] and not stalled["observationsFresh"]
    reset = await_status(worker, lambda s: s["lastInterruption"]["reason"] == "silent_reset", timeout=13)
    assert reset["commandReady"] and not reset["commandsEnabled"]
    host.paused = False
    live = await_status(worker, lambda s: s["commandsEnabled"])
    assert live["connectedAt"] == initial["connectedAt"]
    assert not host.actions


def test_worker_restore_uses_only_explicit_endpoint_and_no_motor_state(pair):
    host, worker = pair
    before = await_status(worker, lambda s: s["commandsEnabled"])
    assert worker.request("disconnect", ipAddress=host.ip)["ok"]
    assert worker.request("restore", ipAddress=host.ip, commandPort=host.command_port,
                          observationPort=host.observation_port)["ok"]
    after = await_status(worker, lambda s: s["commandsEnabled"])
    assert after["linkEpoch"] != before["linkEpoch"]
    assert after["lastInterruption"]["reason"] == "restored"
    assert not after["control"]["active"] and not host.actions
    assert not worker.request("connect", ipAddress=host.ip, commandPort=host.observation_port,
                              observationPort=host.command_port)["ok"]
    assert worker.connect(host)["data"]["connection"]["linkEpoch"] == after["linkEpoch"]


def test_joint_waypoint_holds_absolute_position_with_delayed_feedback(pair):
    host, worker = pair
    live = await_status(worker, lambda status: status["jointWaypoints"])
    # UI saw 12.0 and requested +1. The newer hardware sample is 12.5.
    args = dict(operation="servo", side="left", joint="shoulder_pan", delta=1,
                waypoint=13, controllerId="sim", linkEpoch=live["linkEpoch"], sequence=1)
    assert worker.request("control", ipAddress=host.ip, control=args)["ok"]
    time.sleep(.22)
    assert [a.left_arm_target_joints.shoulder_pan for a in host.actions] == [13]
    for n, target in enumerate((12, 16, 101, -101, True), 2):
        assert not worker.request("control", ipAddress=host.ip, control=dict(args, sequence=n, waypoint=target))["ok"]
    assert worker.request("control", ipAddress=host.ip, control=dict(args, sequence=7, waypoint=12.5))["ok"]
    assert worker.request("control", ipAddress=host.ip, control=dict(args, sequence=8, delta=-1, waypoint=12))["ok"]
    time.sleep(.1)
    assert [a.left_arm_target_joints.shoulder_pan for a in host.actions] == [13, 12]


def test_single_absolute_target_and_bounded_jog(pair):
    host, worker = pair
    live = await_status(worker, lambda status: status["jointTargets"])
    args = dict(operation="servo", side="left", joint="shoulder_pan", controllerId="sim",
                linkEpoch=live["linkEpoch"], target=-25)
    def command(sequence, **changes):
        control = dict(args, sequence=sequence, **changes)
        return worker.request("control", ipAddress=host.ip, control=control)["ok"]
    for n, bad in enumerate([dict(target=True), dict(target=101), dict(target=-101), dict(delta=1),
                              dict(waypoint=10), dict(joint="gripper"), dict(jogDirection=-1),
                              dict(target=13, jogDirection=-1), dict(linkEpoch="stale")], 1):
        assert not command(n, **bad)
    assert command(10)
    time.sleep(.25)
    assert [a.left_arm_target_joints.shoulder_pan for a in host.actions] == [-25]
    assert command(11, target=13, jogDirection=1)
    time.sleep(.11)
    assert command(12, target=14, jogDirection=1)
    time.sleep(.12)
    assert [a.left_arm_target_joints.shoulder_pan for a in host.actions] == [-25, 13, 14]


def test_stream_rate_limited_to_same_endpoint_or_continuous_jog(pair):
    host, worker = pair
    live = await_status(worker, lambda status: status["jointStreaming"])
    def send(n, target, **more):
        args = dict(operation="servo", side="left", joint="shoulder_pan", controllerId="stream",
                    sequence=n, linkEpoch=live["linkEpoch"], target=target, **more)
        return worker.request("control", ipAddress=host.ip, control=args)["ok"]
    assert send(1, 100)
    time.sleep(.055)
    assert not send(2, -100)
    assert send(3, 100)
    time.sleep(.18)
    assert not send(4, 30, jogDirection=1)
    assert send(5, 17.5, jogDirection=1)
    time.sleep(.05)
    assert send(6, 22.5, jogDirection=1)
    time.sleep(.05)
    assert not send(7, 31, jogDirection=1)
    assert send(8, 27.5, jogDirection=1)
    time.sleep(.05)
    assert not send(9, 33, jogDirection=1)
    assert [a.left_arm_target_joints.shoulder_pan for a in host.actions] == [100, 100, 17.5, 22.5, 27.5]

@pytest.mark.parametrize("fail", [False, True])
def test_interleaved_frames_have_independent_expiry_and_health(pair, fail):
    host, worker = pair
    host.rotate = True
    time.sleep(.1)
    def available(name):
        return worker.request("camera", ipAddress=host.ip, camera=name)["ok"]
    assert available("front") and available("wrist")
    args = dict(operation="servo", side="left", joint="shoulder_pan", delta=1,
                controllerId="feedback", sequence=1)
    assert worker.request("control", ipAddress=host.ip, control=args)["ok"]
    host.front_ok = not fail
    time.sleep(.1 if fail else .55)
    assert host.actions[-1].prefer_joint_feedback
    assert not available("front") and available("wrist")
    host.rotate = False
    time.sleep(.1)
    assert available("front") and not available("wrist")


def test_stalled_native_servo_request_is_not_reissued_after_timeout(pair):
    host, worker = pair
    args = dict(operation="servo", side="left", joint="shoulder_pan", delta=1,
                controllerId="slow", sequence=1)
    stamp = int(time.time() * 1000)
    for late in (stamp - 300, stamp + 5000):
        reply = worker.request("control", ipAddress=host.ip, control=args, submittedAtMs=late)
        assert not reply["ok"] and "expired" in reply["error"]
    time.sleep(.05)
    assert not host.actions
    assert worker.request("control", ipAddress=host.ip, control=args,
                          submittedAtMs=int(time.time() * 1000))["ok"]


def test_reset_alternates_arms_with_independent_lead_checks(pair):
    host, worker = pair
    def jog(seq, side, target):
        args = dict(operation="servo", side=side, joint="shoulder_pan", controllerId="reset",
                    sequence=seq, target=target, jogDirection=1)
        result = worker.request("control", ipAddress=host.ip, control=args)
        time.sleep(.036)
        return result["ok"]
    assert jog(1, "left", 16)
    assert jog(2, "right", 17)
    assert jog(3, "left", 22)
    assert jog(4, "right", 23)
    assert not jog(5, "left", 30)  # more than 7.5 from the last left target
    assert not jog(6, "right", 22)
    assert len(host.actions) == 4

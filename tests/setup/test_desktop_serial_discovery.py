"""Exercise permission failures in the actual desktop motor probe."""

import ast
import errno
import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace

import pytest


SERVICE = (
    Path(__file__).resolve().parents[2]
    / "src-tauri/src/modules/control/services/configuration/calibration_service.rs"
)
SCRIPT = SERVICE.read_text().split(
    'const DESKTOP_LIST_SERIAL_PORTS_SCRIPT: &str = r#"', 1
)[1].split('"#;', 1)[0]
PROBE_SCRIPT = ast.literal_eval(next(
    node.value for node in ast.parse(SCRIPT).body
    if isinstance(node, ast.Assign)
    and any(isinstance(target, ast.Name) and target.id == "PROBE_SCRIPT" for target in node.targets)
))


def probe(monkeypatch, capsys, *, error, member=False, platform="linux", vanished=False):
    class Bus:
        is_connected = False

        def __init__(self, port, motors):
            assert port == "/dev/ttyACM0"

        def connect(self, handshake):
            assert handshake is False
            try:
                raise error
            except Exception as cause:
                raise ConnectionError("Could not connect") from cause

    feetech = ModuleType("lerobot.motors.feetech")
    feetech.FeetechMotorsBus = Bus
    monkeypatch.setitem(sys.modules, "lerobot", ModuleType("lerobot"))
    monkeypatch.setitem(sys.modules, "lerobot.motors", ModuleType("lerobot.motors"))
    monkeypatch.setitem(sys.modules, "lerobot.motors.feetech", feetech)
    monkeypatch.setitem(sys.modules, "grp", SimpleNamespace(
        getgrgid=lambda gid: SimpleNamespace(
            gr_name="dialout", gr_gid=20, gr_mem=["fixture"] if member else []
        )
    ))

    def stat(path):
        if vanished:
            raise FileNotFoundError(str(path))
        return SimpleNamespace(st_gid=20)

    monkeypatch.setattr(Path, "stat", stat)
    monkeypatch.setattr("getpass.getuser", lambda: "fixture")
    monkeypatch.setattr("os.getgroups", lambda: [1000], raising=False)
    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.setattr(sys, "argv", ["-c", "/dev/ttyACM0"])
    exec(compile(PROBE_SCRIPT, "desktop-motor-probe", "exec"), {})
    return json.loads(capsys.readouterr().out)


def test_preserves_underlying_serial_error(monkeypatch, capsys):
    result = probe(monkeypatch, capsys, error=OSError(errno.EBUSY, "Device busy"))
    assert "Device busy" in result["probeError"]
    assert "Could not connect" not in result["probeError"]
    assert result["motorIds"] == []


def test_explains_missing_linux_serial_group(monkeypatch, capsys):
    result = probe(monkeypatch, capsys, error=PermissionError(errno.EACCES, "Denied"))
    assert "Permission denied opening /dev/ttyACM0" in result["probeError"]
    assert "sudo usermod -aG dialout fixture" in result["probeError"]
    assert "restart Linux" in result["probeError"]


def test_distinguishes_stale_session_from_missing_membership(monkeypatch, capsys):
    result = probe(monkeypatch, capsys, error=PermissionError(errno.EACCES, "Denied"), member=True)
    assert "already belongs to dialout" in result["probeError"]
    assert "old permissions" in result["probeError"]
    assert "sg dialout" in result["probeError"]
    assert "usermod" not in result["probeError"]


def test_disappearing_device_does_not_abort_error_report(monkeypatch, capsys):
    result = probe(monkeypatch, capsys, error=PermissionError(errno.EACCES, "Denied"), vanished=True)
    assert result["probeError"] == "Permission denied opening /dev/ttyACM0."


@pytest.mark.parametrize("platform", ["darwin", "win32"])
def test_linux_commands_are_not_suggested_on_other_platforms(monkeypatch, capsys, platform):
    result = probe(monkeypatch, capsys, error=PermissionError(errno.EACCES, "Denied"), platform=platform)
    assert result["probeError"] == "Permission denied opening /dev/ttyACM0."

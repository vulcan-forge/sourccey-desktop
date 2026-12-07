from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "setup/shared"))
from setup.shared.setup_python import PythonSetupManager
import setup.shared.setup_python as setup_python_module


@pytest.fixture
def setup_case(tmp_path, monkeypatch):
    root = tmp_path / "modules/lerobot-vulcan"
    root.mkdir(parents=True)
    (root / "pyproject.toml").write_text("[project]\nname='lerobot'\nversion='0.7.1'\n")
    scripts = root / ".venv" / ("Scripts" if setup_python_module.os.name == "nt" else "bin")
    scripts.mkdir(parents=True)
    (scripts / ("python.exe" if setup_python_module.os.name == "nt" else "python")).touch()
    (scripts / ("sourccey-setup.exe" if setup_python_module.os.name == "nt" else "sourccey-setup")).touch()
    messages, calls = [], []
    manager = PythonSetupManager(tmp_path, messages.append, messages.append, messages.append, messages.append)
    monkeypatch.setattr(manager, "_build_real_user_env_overrides", lambda: {"SOURCCEY_UV_BIN": "/tmp/uv"})
    monkeypatch.setattr(setup_python_module.os, "geteuid", lambda: 1000)
    monkeypatch.delenv("SOURCCEY_ROBOT_REF", raising=False)

    def fake(command, cwd, env):
        calls.append((command, cwd, env))
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(manager, "_run_command_as_real_user", fake)
    return manager, calls, messages, root


@pytest.mark.parametrize("desktop", [False, True])
def test_explicit_plugin_install_works_without_vulcan_wrapper_extras(setup_case, desktop):
    manager, calls, _, root = setup_case
    assert manager.setup_python_environment(desktop=desktop)
    command = calls[0][0]
    assert command[:3] == ["/tmp/uv", "pip", "install"]
    assert "--python" in command and str(root / ".venv") in command[command.index("--python")+1]
    assert ".[xvla]" in command if desktop else "." in command
    assert command[-1].startswith("lerobot-robot-sourccey[desktop] @" if desktop else "lerobot-robot-sourccey[robot] @")
    assert command[-1].endswith(".git@main")
    assert calls[-1][0][1:] == ["desktop" if desktop else "robot"]
    if not desktop:
        assert "DEFAULT_PLAYBACK_VOLUME == 100" in calls[1][0][-1]
        assert "set_robot_playback_volume" in calls[1][0][-1]
    assert all(cwd == root for _, cwd, _ in calls)


def test_local_checkout_is_installed_editably_and_never_pulled(setup_case):
    manager, calls, _, root = setup_case
    plugin = root.parent / "lerobot-robot-sourccey"
    package = plugin / "src/lerobot_robot_sourccey"
    package.mkdir(parents=True)
    (package / "__init__.py").touch()
    assert manager.setup_python_environment(skip_udev=True)
    assert calls[0][0][-2:] == ["-e", str(plugin)+"[robot]"]
    assert calls[-1][0][1:] == ["robot", "--skip-udev"]
    assert all(command[0] != "git" for command, _, _ in calls)


def test_release_ref_can_be_selected_explicitly(setup_case, monkeypatch):
    manager, calls, _, _ = setup_case
    monkeypatch.setenv("SOURCCEY_ROBOT_REF", "v0.2.5")
    assert manager.setup_python_environment()
    assert calls[0][0][-1].endswith(".git@v0.2.5")


def test_old_plugin_capability_failure_stops_before_privileged_setup(setup_case, monkeypatch):
    manager, calls, messages, _ = setup_case

    def fake(command, cwd, env):
        calls.append((command, cwd, env))
        return SimpleNamespace(returncode=1 if len(calls) == 2 else 0)

    monkeypatch.setattr(manager, "_run_command_as_real_user", fake)
    assert not manager.setup_python_environment()
    assert len(calls) == 2
    assert any("lacks current audio/motion/telemetry support" in message for message in messages)


def test_failed_package_install_stops_post_install(setup_case, monkeypatch):
    manager, calls, _, _ = setup_case

    def fail(command, cwd, env):
        calls.append((command, cwd, env))
        return SimpleNamespace(returncode=1)

    monkeypatch.setattr(manager, "_run_command_as_real_user", fail)
    assert not manager.setup_python_environment()
    assert len(calls) == 1


def test_missing_environment_is_created_with_supported_python(setup_case):
    manager, calls, _, root = setup_case
    scripts = root / ".venv" / ("Scripts" if setup_python_module.os.name == "nt" else "bin")
    (scripts / ("python.exe" if setup_python_module.os.name == "nt" else "python")).unlink()
    assert manager.setup_python_environment()
    assert calls[0][0] == ["/tmp/uv", "venv", "--python", "3.12", str(root / ".venv")]


def test_invalid_ref_is_rejected_before_install(setup_case, monkeypatch):
    manager, calls, _, _ = setup_case
    monkeypatch.setenv("SOURCCEY_ROBOT_REF", "main; shell-command")
    assert not manager.setup_python_environment()
    assert not calls

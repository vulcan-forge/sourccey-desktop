from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "setup/shared"))
from setup.shared.setup_python import PythonSetupManager
import setup.shared.setup_python as setup_python_module


@pytest.fixture
def setup_case(tmp_path, monkeypatch):
    root = tmp_path / "modules/lerobot-vulcan"
    root.mkdir(parents=True)
    (root / "pyproject.toml").write_text("[project]\nname='lerobot'\nversion='0.6.2'\n")
    scripts = root / ".venv" / ("Scripts" if setup_python_module.os.name == "nt" else "bin")
    scripts.mkdir(parents=True)
    (scripts / ("python.exe" if setup_python_module.os.name == "nt" else "python")).touch()
    (scripts / ("sourccey-setup.exe" if setup_python_module.os.name == "nt" else "sourccey-setup")).touch()
    messages, calls = [], []
    manager = PythonSetupManager(tmp_path, messages.append, messages.append, messages.append, messages.append)
    monkeypatch.setattr(manager, "_build_real_user_env_overrides", lambda: {"SOURCCEY_UV_BIN": "/tmp/uv"})
    monkeypatch.setattr(setup_python_module.os, "geteuid", lambda: 1000, raising=False)
    monkeypatch.delenv("SOURCCEY_ROBOT_REF", raising=False)

    def fake(command, cwd, env):
        calls.append((command, cwd, env))
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(manager, "_run_command_as_real_user", fake)
    return manager, calls, messages, root


@pytest.mark.parametrize("desktop", [False, True])
def test_release_lock_is_synced_before_only_the_plugin_is_replaced(setup_case, desktop):
    manager, calls, _, root = setup_case
    assert manager.setup_python_environment(desktop=desktop)
    profile = "desktop" if desktop else "robot"
    expected_sync = ["/tmp/uv", "sync", "--locked", "--extra", f"sourccey-{profile}"]
    if desktop:
        expected_sync += ["--extra", "xvla"]
    assert calls[0][0] == expected_sync
    overlay = calls[1][0]
    assert overlay[:3] == ["/tmp/uv", "pip", "install"]
    assert "--no-deps" in overlay
    assert "-e" not in overlay  # Never re-resolve editable Vulcan and all its dependencies.
    assert "--upgrade-package" not in overlay
    assert overlay[-1] == (f"lerobot-robot-sourccey[{profile}] @ git+https://github.com/"
                           f"vulcan-forge/lerobot-robot-sourccey.git@{setup_python_module.SOURCCEY_ROBOT_REVISION}")
    assert calls[2][0][:3] == ["/tmp/uv", "pip", "check"]
    assert Path(calls[3][0][1]).name == "check_plugin_dependencies.py"
    assert calls[3][0][-1] == profile
    assert calls[-1][0][1:] == [profile]
    assert "PROTOCOL_VERSION == 2" in calls[4][0][-1]
    if not desktop:
        assert "DEFAULT_PLAYBACK_VOLUME == 100" in calls[5][0][-1]
        assert "expires_at_unix_ms" in calls[5][0][-1]
    assert all(cwd == root for _, cwd, _ in calls)


def test_local_checkout_is_preserved_but_cannot_replace_locked_dependencies(setup_case):
    manager, calls, _, root = setup_case
    plugin = root.parent / "lerobot-robot-sourccey"
    package = plugin / "src/lerobot_robot_sourccey"
    package.mkdir(parents=True)
    (package / "__init__.py").touch()
    assert manager.setup_python_environment(skip_udev=True)
    assert calls[0][0][1:3] == ["sync", "--locked"]
    assert "--no-deps" in calls[1][0]
    assert calls[1][0][-2:] == ["-e", str(plugin) + "[robot]"]
    assert calls[-1][0][1:] == ["robot", "--skip-udev"]
    assert all(command[0] != "git" for command, _, _ in calls)


def test_release_ref_can_be_selected_explicitly(setup_case, monkeypatch):
    manager, calls, _, _ = setup_case
    monkeypatch.setenv("SOURCCEY_ROBOT_REF", "v0.2.6")
    assert manager.setup_python_environment()
    assert calls[1][0][-1].endswith(".git@v0.2.6")
    assert "--no-deps" in calls[1][0]


@pytest.mark.parametrize("failure_index", range(5))
def test_each_failed_stage_stops_without_unlocked_fallback_or_post_install(setup_case, monkeypatch, failure_index):
    manager, calls, _, _ = setup_case

    def fail(command, cwd, env):
        calls.append((command, cwd, env))
        return SimpleNamespace(returncode=1 if len(calls) - 1 == failure_index else 0)

    monkeypatch.setattr(manager, "_run_command_as_real_user", fail)
    assert not manager.setup_python_environment()
    assert len(calls) == failure_index + 1
    assert all("--no-deps" in command for command, _, _ in calls if command[1:3] == ["pip", "install"])
    assert not any(Path(command[0]).name.startswith("sourccey-setup") for command, _, _ in calls)


def test_uv_sync_creates_missing_environment_instead_of_forcing_python_minor(setup_case):
    manager, calls, _, root = setup_case
    scripts = root / ".venv" / ("Scripts" if setup_python_module.os.name == "nt" else "bin")
    (scripts / ("python.exe" if setup_python_module.os.name == "nt" else "python")).unlink()
    assert manager.setup_python_environment()
    assert calls[0][0][1:3] == ["sync", "--locked"]
    assert not any("venv" in command for command, _, _ in calls)


def test_invalid_ref_is_rejected_before_environment_changes(setup_case, monkeypatch):
    manager, calls, _, _ = setup_case
    monkeypatch.setenv("SOURCCEY_ROBOT_REF", "main; shell-command")
    assert not manager.setup_python_environment()
    assert not calls


def test_invalid_local_checkout_is_rejected_before_sync(setup_case):
    manager, calls, _, root = setup_case
    (root.parent / "lerobot-robot-sourccey").mkdir()
    assert not manager.setup_python_environment()
    assert not calls

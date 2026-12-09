from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "setup/shared"))
import check_plugin_dependencies as checker


@pytest.fixture
def graph(monkeypatch):
    packages = {
        "plugin": ("0.2.6", ['torch>=2.7', 'plugin[hardware]; extra == "robot"',
                              'unused; extra == "desktop"', 'impossible; python_version < "0"']),
        "torch": ("2.9.1", ["filelock>=3"]),
        "filelock": ("3.29.0", []),
    }
    packages["plugin"][1].append('gpio>=2; extra == "hardware"')
    packages["gpio"] = ("2.0.1", [])

    def lookup(name):
        if name not in packages:
            raise checker.metadata.PackageNotFoundError(name)
        return packages[name]

    monkeypatch.setattr(checker.metadata, "requires", lambda name: lookup(name)[1])
    monkeypatch.setattr(checker.metadata, "version", lambda name: lookup(name)[0])
    return packages


def test_nested_self_referencing_robot_extras_are_compatible(graph):
    assert checker.check_dependencies("plugin", ("robot",)) == []


def test_missing_hardware_extra_is_rejected(graph):
    del graph["gpio"]
    assert any("missing gpio" in error for error in checker.check_dependencies("plugin", ("robot",)))


def test_extra_version_conflict_is_rejected(graph):
    graph["gpio"] = ("1.0", [])
    assert any("found 1.0" in error for error in checker.check_dependencies("plugin", ("robot",)))


def test_transitive_conflict_is_rejected(graph):
    graph["filelock"] = ("2.0", [])
    assert any("filelock" in error for error in checker.check_dependencies("plugin", ("robot",)))


def test_unselected_extras_and_false_platform_markers_are_ignored(graph):
    del graph["gpio"]
    assert checker.check_dependencies("plugin") == []


def test_selected_desktop_extra_is_checked(graph):
    assert any("missing unused" in error for error in checker.check_dependencies("plugin", ("desktop",)))


def test_missing_root_package_is_reported(graph):
    assert checker.check_dependencies("absent") == ["Missing package: absent"]

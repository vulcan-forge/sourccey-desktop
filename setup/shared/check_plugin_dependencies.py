"""Check installed plugin extras without resolving or installing dependencies."""

from __future__ import annotations

import sys
from importlib import metadata

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name


def check_dependencies(package: str, extras: tuple[str, ...] = ()) -> list[str]:
    """Traverse activated extras, including self-references such as robot -> hardware."""
    pending = [(package, frozenset(extras))]
    visited = set()
    errors = set()
    while pending:
        name, selected = pending.pop()
        key = (canonicalize_name(name), selected)
        if key in visited:
            continue
        visited.add(key)
        try:
            requirements = metadata.requires(name) or []
        except metadata.PackageNotFoundError:
            errors.add(f"Missing package: {name}")
            continue
        for value in requirements:
            req = Requirement(value)
            if req.marker and not any(req.marker.evaluate({"extra": extra}) for extra in selected | {""}):
                continue
            try:
                installed = metadata.version(req.name)
            except metadata.PackageNotFoundError:
                errors.add(f"{name} requires missing {req}")
                continue
            if req.specifier and not req.specifier.contains(installed, prereleases=True):
                errors.add(f"{name} requires {req}, found {installed}")
            pending.append((req.name, frozenset(req.extras)))
    return sorted(errors)


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in {"robot", "desktop"}:
        print("Usage: check_plugin_dependencies.py robot|desktop", file=sys.stderr)
        return 2
    errors = check_dependencies("lerobot-robot-sourccey", (sys.argv[1],))
    for error in errors:
        print(error, file=sys.stderr)
    if not errors:
        print(f"Sourccey {sys.argv[1]} dependencies match the installed release runtime")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())

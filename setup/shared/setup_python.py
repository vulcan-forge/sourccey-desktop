#!/usr/bin/env python3
"""
Python Setup Utilities for Sourccey Desktop

This module contains Python-specific setup functions used by desktop setup scripts.
"""

import os
import platform
import subprocess
import sys
import shutil
import shlex
import re
from pathlib import Path
from typing import Callable, Optional

from setup_helper import get_real_user_home, should_run_as_user, wrap_command

SOURCCEY_ROBOT_REVISION = "2489b21a5aef97c422866262d121335b55d44657"

#################################################################
# Helper Functions
#################################################################

def _is_path_within(candidate: Path, directory: Path) -> bool:
    """Return whether candidate is inside directory."""
    try:
        candidate.resolve().relative_to(directory.resolve())
        return True
    except Exception:
        return False


def find_user_binary(binary_name: str, search_dirs: list) -> Optional[Path]:
    """
    Find a binary executable, handling sudo scenarios on Linux.

    Args:
        binary_name: Name of the binary to find (e.g., 'uv', 'cargo')
        search_dirs: List of relative directories to search in user's home

    Returns:
        Path to the binary if found, None otherwise
    """
    # Resolve user homes first so sudo/root sessions don't accidentally prefer
    # binaries from /root over the real user's installation.
    user_home = Path(get_real_user_home()).expanduser()
    current_home = Path.home().expanduser()
    running_as_other_user = (
        os.name != "nt"
        and hasattr(os, "geteuid")
        and os.geteuid() == 0
        and os.environ.get("SUDO_USER")
        and user_home != current_home
    )

    # First, check if binary is already in PATH.
    binary_path = shutil.which(binary_name)
    if binary_path:
        candidate = Path(binary_path)
        if not (running_as_other_user and _is_path_within(candidate, current_home)):
            return candidate

    # Potential binary locations
    search_paths = []
    binary_candidates = [binary_name]
    if os.name == "nt" and not binary_name.lower().endswith(".exe"):
        binary_candidates.append(f"{binary_name}.exe")

    # Check user's home directory subdirectories
    if user_home:
        for search_dir in search_dirs:
            for candidate in binary_candidates:
                search_paths.append(user_home / search_dir / candidate)

    # Check current user's home only when it won't accidentally prefer /root.
    if not running_as_other_user:
        for search_dir in search_dirs:
            for candidate in binary_candidates:
                search_paths.append(current_home / search_dir / candidate)

    # Check common system locations
    if os.name != 'nt':  # Not Windows
        search_paths.extend([
            Path(f"/usr/local/bin/{binary_name}"),
            Path(f"/usr/bin/{binary_name}"),
        ])

    # Find first existing path
    for path in search_paths:
        if path.exists() and path.is_file():
            # Add to PATH if not already there
            bin_dir = str(path.parent)
            current_path = os.environ.get("PATH", "")
            if bin_dir not in current_path:
                os.environ["PATH"] = f"{bin_dir}{os.pathsep}{current_path}" if current_path else bin_dir
            return path

    return None

#################################################################
# Python Setup Manager Class
#################################################################

class PythonSetupManager:
    """Manager class for Python-related setup operations"""

    def __init__(
        self,
        project_root: Path,
        print_status: Callable,
        print_success: Callable,
        print_warning: Callable,
        print_error: Callable
    ):
        self.project_root = project_root
        self.print_status = print_status
        self.print_success = print_success
        self.print_warning = print_warning
        self.print_error = print_error

    def _build_real_user_env_overrides(self) -> dict[str, str]:
        """Build env overrides so delegated setup uses the real user's uv/home."""
        # The delegated LeRobot setup selects Python 3.12 when creating a new
        # environment and reuses an existing supported 3.12 or 3.13 environment.
        # Do not export UV_PYTHON here: it would make later bare uv commands
        # reject a valid 3.13 .venv while looking specifically for Python 3.12.
        env_overrides: dict[str, str] = {}
        should_run, sudo_user = should_run_as_user()

        uv_path = find_user_binary("uv", [".local/bin", ".cargo/bin"])
        if uv_path:
            env_overrides["SOURCCEY_UV_BIN"] = str(uv_path)

        if not should_run or os.name == "nt" or not sudo_user:
            return env_overrides

        user_home = Path(get_real_user_home()).expanduser()
        current_home = Path.home().expanduser()

        env_overrides["HOME"] = str(user_home)
        env_overrides["USER"] = sudo_user
        env_overrides["LOGNAME"] = sudo_user
        env_overrides["XDG_CACHE_HOME"] = str(user_home / ".cache")
        env_overrides["XDG_CONFIG_HOME"] = str(user_home / ".config")
        env_overrides["XDG_DATA_HOME"] = str(user_home / ".local" / "share")
        env_overrides["XDG_STATE_HOME"] = str(user_home / ".local" / "state")

        preferred_bins = [
            str(user_home / ".local" / "bin"),
            str(user_home / ".cargo" / "bin"),
        ]
        current_path_entries = [
            entry for entry in os.environ.get("PATH", "").split(os.pathsep) if entry
        ]
        filtered_entries = []
        for entry in current_path_entries:
            entry_path = Path(entry).expanduser()
            if current_home != user_home and _is_path_within(entry_path, current_home):
                continue
            filtered_entries.append(entry)

        combined_path = []
        for entry in preferred_bins + filtered_entries:
            if entry and entry not in combined_path:
                combined_path.append(entry)
        env_overrides["PATH"] = os.pathsep.join(combined_path)

        return env_overrides

    def _run_command_as_real_user(self, command: list[str], cwd: Path, env_overrides: dict[str, str]) -> subprocess.CompletedProcess:
        """Run a command as the original sudo user with explicit env overrides."""
        should_run, sudo_user = should_run_as_user()
        if should_run and os.name != "nt" and sudo_user:
            cmd_str = " ".join(shlex.quote(str(arg)) for arg in command)
            cwd_str = shlex.quote(str(cwd))
            wrapped_cmd = ["sudo", "-u", sudo_user, "-H", "env"]
            wrapped_cmd.extend(f"{key}={value}" for key, value in env_overrides.items())
            wrapped_cmd.extend(["bash", "-lc", f"cd {cwd_str} && {cmd_str}"])
            return subprocess.run(wrapped_cmd, cwd=Path("/"))

        env = os.environ.copy()
        env.update(env_overrides)
        return subprocess.run(command, cwd=cwd, env=env)

    #################################################################
    # Python Version Check
    #################################################################

    def check_python_version(
        self, min_major: int = 3, min_minor: int = 10, min_micro: int = 0
    ) -> bool:
        """Check if Python 3.10+ is installed"""
        self.print_status("Checking Python version...")

        version = sys.version_info
        current_version = (version.major, version.minor, version.micro)
        minimum_version = (min_major, min_minor, min_micro)
        if current_version < minimum_version:
            self.print_error(
                f"Python {min_major}.{min_minor}.{min_micro}+ is required, "
                f"but found {version.major}.{version.minor}.{version.micro}"
            )
            self.print_error(
                f"Please install Python {min_major}.{min_minor}.{min_micro} "
                "or higher from https://python.org"
            )
            return False

        self.print_success(f"Python {version.major}.{version.minor}.{version.micro} is installed")
        return True

    #################################################################
    # UV Package Manager Check
    #################################################################

    def _select_linux_shell_rc_file(self, user_home: Path) -> Path:
        """Choose the most appropriate Linux shell startup file for PATH updates."""
        shell_name = ""

        if os.name != "nt":
            sudo_user = os.environ.get("SUDO_USER")
            if sudo_user and hasattr(os, "geteuid") and os.geteuid() == 0:
                try:
                    import pwd

                    shell_name = Path(pwd.getpwnam(sudo_user).pw_shell).name
                except Exception:
                    shell_name = ""

        if not shell_name:
            shell = os.environ.get("SHELL", "")
            shell_name = Path(shell).name if shell else ""

        if shell_name == "zsh":
            ordered_candidates = [".zshrc", ".profile", ".bashrc"]
        elif shell_name == "bash":
            ordered_candidates = [".bashrc", ".profile", ".zshrc"]
        else:
            ordered_candidates = [".profile", ".bashrc", ".zshrc"]

        for candidate in ordered_candidates:
            candidate_path = user_home / candidate
            if candidate_path.exists():
                return candidate_path

        return user_home / ordered_candidates[0]

    def _persist_linux_path_entry(self, path_dir: Path) -> None:
        """Persist a PATH entry in the Linux user's shell startup file."""
        if platform.system() != "Linux":
            return

        user_home = Path(get_real_user_home())
        rc_file = self._select_linux_shell_rc_file(user_home)

        try:
            path_dir = path_dir.resolve()
        except Exception:
            pass

        try:
            relative_path = path_dir.relative_to(user_home)
            if str(relative_path) == ".":
                path_expr = "$HOME"
            else:
                path_expr = f"$HOME/{relative_path.as_posix()}"
        except ValueError:
            path_expr = str(path_dir)

        marker_start = "# >>> sourccey uv path >>>"
        marker_end = "# <<< sourccey uv path <<<"
        snippet = (
            f"\n{marker_start}\n"
            f'export PATH="{path_expr}:$PATH"\n'
            f"{marker_end}\n"
        )

        try:
            existing = rc_file.read_text(encoding="utf-8") if rc_file.exists() else ""
        except OSError as e:
            self.print_warning(f"Could not read {rc_file}: {e}")
            return

        if marker_start in existing or f'export PATH="{path_expr}:$PATH"' in existing:
            self.print_status(f"uv PATH already configured in {rc_file}")
            return

        file_existed = rc_file.exists()

        try:
            rc_file.parent.mkdir(parents=True, exist_ok=True)
            with rc_file.open("a", encoding="utf-8") as handle:
                handle.write(snippet)

            # Keep file ownership with the real user when setup is executed via sudo.
            if (
                not file_existed
                and os.name != "nt"
                and hasattr(os, "geteuid")
                and os.geteuid() == 0
                and os.environ.get("SUDO_USER")
            ):
                try:
                    import pwd

                    sudo_user = os.environ["SUDO_USER"]
                    user_info = pwd.getpwnam(sudo_user)
                    os.chown(rc_file, user_info.pw_uid, user_info.pw_gid)
                except Exception as chown_error:
                    self.print_warning(
                        f"Added PATH config but could not update ownership for {rc_file}: {chown_error}"
                    )

            self.print_success(f"Persisted uv PATH in {rc_file}")
            self.print_status(f"Open a new terminal or run: source {rc_file}")
        except OSError as e:
            self.print_warning(f"Failed to update {rc_file}: {e}")

    def install_uv(self) -> bool:
        """Install uv using a platform-appropriate flow."""
        self.print_status("Installing uv...")
        original_path_entries = set(filter(None, os.environ.get("PATH", "").split(os.pathsep)))

        pipx_path = find_user_binary("pipx", [".local/bin"])
        is_linux = platform.system() == "Linux"
        has_apt = shutil.which("apt-get") is not None

        try:
            if is_linux and has_apt and not pipx_path:
                self.print_status("pipx not found. Installing Debian prerequisites for uv...")
                install_cmd = ["apt-get", "install", "-y", "python3-full", "python3-pip", "pipx"]
                if hasattr(os, "geteuid") and os.geteuid() != 0:
                    install_cmd = ["sudo"] + install_cmd
                subprocess.run(install_cmd, check=True)
                pipx_path = find_user_binary("pipx", [".local/bin"])

            if pipx_path:
                # Ensure user-level paths are registered, then install uv for the invoking user.
                ensurepath_cmd, ensurepath_cwd = wrap_command([str(pipx_path), "ensurepath"], Path.cwd())
                subprocess.run(
                    ensurepath_cmd,
                    cwd=ensurepath_cwd,
                    check=False,
                    capture_output=True,
                    text=True,
                )

                install_cmd, install_cwd = wrap_command(
                    [str(pipx_path), "install", "--force", "uv"],
                    Path.cwd(),
                )
                subprocess.run(install_cmd, cwd=install_cwd, check=True)
            else:
                self.print_status("pipx not found. Falling back to pip user install for uv...")
                subprocess.run([sys.executable, "-m", "pip", "install", "--user", "uv"], check=True)

            uv_path = find_user_binary("uv", [".cargo/bin", ".local/bin"])
            if uv_path:
                self.print_success(f"uv installed successfully at {uv_path}")
                if str(uv_path.parent) not in original_path_entries:
                    self._persist_linux_path_entry(uv_path.parent)
                    self.print_warning(
                        f"uv is in {uv_path.parent}. PATH has been persisted for future shells."
                    )
                    self.print_warning(
                        f"Run now in this shell: export PATH=\"{uv_path.parent}:$PATH\""
                    )
                return True

            self.print_error("uv installation finished but uv binary was not found in PATH.")
            self.print_error("Try reopening the terminal and rerunning setup.")
            return False
        except subprocess.CalledProcessError as e:
            self.print_error(f"Error installing uv: {e}")
            return False

    def ensure_uv(self) -> bool:
        """Ensure uv is available; install it automatically when missing."""
        if self.check_uv():
            return True

        self.print_status("uv not found, attempting to install automatically...")
        if not self.install_uv():
            return False

        return self.check_uv()

    def check_uv(self) -> bool:
        """Check if uv is installed."""
        self.print_status("Checking uv installation...")
        uv_in_path = shutil.which("uv")

        # Use helper to find uv
        uv_path = find_user_binary("uv", [".cargo/bin", ".local/bin"])

        if not uv_path:
            self.print_warning("uv is not installed")
            self.print_warning("Install uv from https://docs.astral.sh/uv/getting-started/installation/")
            return False

        # Try to get version
        try:
            # Check version (automatically runs as user if sudo is detected)
            wrapped_cmd, actual_cwd = wrap_command([str(uv_path), "--version"], Path.cwd())
            version_result = subprocess.run(
                wrapped_cmd,
                cwd=actual_cwd,
                check=True,
                capture_output=True,
                text=True,
            )

            if version_result and version_result.returncode == 0:
                self.print_success(f"uv is installed at {uv_path}")
        except Exception as e:
            self.print_success(f"uv is installed at {uv_path}")

        if uv_path and not uv_in_path:
            self._persist_linux_path_entry(uv_path.parent)
            self.print_warning(
                f"uv was found at {uv_path}, but it is not on your current shell PATH."
            )
            self.print_warning(
                f"Run now in this shell: export PATH=\"{uv_path.parent}:$PATH\""
            )

        self.clean_uv_cache()

        return True

    def clean_uv_cache(self):
        uv_cache_path = Path(get_real_user_home()) / ".cache/uv/sdists-v9"
        if uv_cache_path.exists():
            try:
                shutil.rmtree(uv_cache_path)
                self.print_success(f"Cleaned UV cache at {uv_cache_path}")
            except PermissionError:
                self.print_warning(f"Permission denied while removing {uv_cache_path}. Try running as the correct user.")
            except Exception as e:
                self.print_warning(f"Failed to clean UV cache: {e}")


    #################################################################
    # Python Environment Setup
    #################################################################

    def setup_python_environment(self, desktop: bool = False, *, skip_udev: bool = False) -> bool:
        """Synchronize the editable lerobot-vulcan environment for this machine."""
        self.print_status("Setting up lerobot-vulcan environment...")

        lerobot_path = self.project_root / "modules" / "lerobot-vulcan"

        if not lerobot_path.exists():
            self.print_error("lerobot-vulcan module not found")
            return False

        pyproject_path = lerobot_path / "pyproject.toml"
        if not pyproject_path.exists():
            self.print_error("lerobot-vulcan pyproject.toml not found")
            return False

        try:
            env_overrides = self._build_real_user_env_overrides()
            uv_path = env_overrides.get("SOURCCEY_UV_BIN")
            if not uv_path:
                resolved_uv = find_user_binary("uv", [".local/bin", ".cargo/bin"])
                if resolved_uv:
                    uv_path = str(resolved_uv)
            if not uv_path:
                self.print_error("uv was not found; run the uv setup step first")
                return False

            machine_profile = "desktop" if desktop else "robot"
            profile = f"sourccey-{machine_profile}"
            plugin_path = self.project_root / "modules" / "lerobot-robot-sourccey"
            if plugin_path.exists():
                if not (plugin_path / "src/lerobot_robot_sourccey/__init__.py").is_file():
                    self.print_error(f"Invalid local Sourccey checkout: {plugin_path}")
                    return False
                plugin_requirement = ["-e", f"{plugin_path}[{machine_profile}]"]
                self.print_status(f"Using local editable Sourccey checkout: {plugin_path}")
            else:
                ref = os.environ.get("SOURCCEY_ROBOT_REF", SOURCCEY_ROBOT_REVISION)
                if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,199}", ref):
                    self.print_error("Invalid SOURCCEY_ROBOT_REF; use a Git tag, commit, or branch")
                    return False
                plugin_requirement = [
                    f"lerobot-robot-sourccey[{machine_profile}] @ "
                    f"git+https://github.com/vulcan-forge/lerobot-robot-sourccey.git@{ref}"
                ]
                self.print_status(f"Installing Sourccey from Git revision {ref}")

            # Preserve the selected Vulcan release's dependency versions and indexes.
            # Never replace a failed locked sync with an unconstrained pip install.
            command = [uv_path, "sync", "--locked", "--extra", profile]
            if desktop:
                command.extend(["--extra", "xvla"])
            self.print_status(f"Synchronizing the locked {profile} environment...")
            result = self._run_command_as_real_user(command, lerobot_path, env_overrides)
            if result.returncode != 0:
                self.print_error(f"Locked {profile} environment setup failed")
                return False

            python_path = lerobot_path / ".venv" / (
                "Scripts/python.exe" if os.name == "nt" else "bin/python"
            )
            # Refresh just the plugin for audio/control support. It cannot change
            # torch or any other dependency chosen by the release lockfile.
            command = [uv_path, "pip", "install", "--python", str(python_path),
                       "--no-deps", *plugin_requirement]
            result = self._run_command_as_real_user(command, lerobot_path, env_overrides)
            if result.returncode != 0:
                self.print_error(f"Sourccey {machine_profile} plugin installation failed")
                return False

            result = self._run_command_as_real_user(
                [uv_path, "pip", "check", "--python", str(python_path)], lerobot_path, env_overrides,
            )
            if result.returncode != 0:
                self.print_error("Sourccey is incompatible with the locked runtime; update the release lockfile instead of upgrading dependencies during setup.")
                return False
            # pip check covers base dependencies; also validate the selected
            # plugin extras, whose dependencies may be conditional or nested.
            result = self._run_command_as_real_user(
                [str(python_path), str(Path(__file__).with_name("check_plugin_dependencies.py")), machine_profile],
                lerobot_path, env_overrides,
            )
            if result.returncode != 0:
                self.print_error("Sourccey profile dependencies do not match the release lockfile; update the lockfile before running post-install setup.")
                return False

            result = self._run_command_as_real_user(
                [str(python_path), "-c",
                 "from lerobot_robot_sourccey.robots.protobuf.sourccey_protobuf import PROTOCOL_VERSION; "
                 "raise SystemExit(0 if PROTOCOL_VERSION == 3 else 1)"],
                lerobot_path, env_overrides,
            )
            if result.returncode != 0:
                self.print_error("Install the Sourccey protocol 3 runtime for positive-up shoulders and positive-open grippers.")
                return False

            if not desktop:
                # Refuse old packages before any privileged post-install work.
                # This also catches an out-of-date local editable checkout.
                result = self._run_command_as_real_user(
                    [str(python_path), "-c",
                     "from lerobot_robot_sourccey.setup import build_parser; "
                     "from lerobot_robot_sourccey.setup_audio import set_robot_playback_volume, DEFAULT_PLAYBACK_VOLUME; "
                     "assert DEFAULT_PLAYBACK_VOLUME == 100; "
                     "from lerobot_robot_sourccey.robots.sourccey.modules.events.executor import LocalAudioConfig; "
                     "assert LocalAudioConfig().tts_words_per_minute == 115; "
                     "from lerobot_robot_sourccey.robots.protobuf.generated.sourccey_pb2 import SourcceyRobotAction, SourcceyRobotState; "
                     "assert 'expires_at_unix_ms' in SourcceyRobotAction.DESCRIPTOR.fields_by_name; "
                     "assert 'telemetry_json' in SourcceyRobotState.DESCRIPTOR.fields_by_name; "
                     "build_parser().parse_args(['robot', '--audio-only', '--dry-run'])"],
                    lerobot_path, env_overrides,
                )
                if result.returncode != 0:
                    self.print_error("Installed Sourccey lacks current audio/motion/telemetry support (protocol 3). Update the local checkout or SOURCCEY_ROBOT_REF.")
                    return False

            setup_executable = lerobot_path / ".venv" / (
                "Scripts/sourccey-setup.exe" if os.name == "nt" else "bin/sourccey-setup"
            )
            if not setup_executable.exists():
                self.print_error(
                    f"Sourccey setup command was not installed at {setup_executable}"
                )
                return False

            machine_profile = "desktop" if desktop else "robot"
            post_install_command = [str(setup_executable), machine_profile]
            if skip_udev:
                post_install_command.append("--skip-udev")
            self.print_status(f"Running Sourccey {machine_profile} post-install setup...")

            should_run_as_root = (
                not desktop
                and os.name != "nt"
                and hasattr(os, "geteuid")
                and os.geteuid() == 0
            )
            if should_run_as_root:
                post_install_env = os.environ.copy()
                post_install_env.update(env_overrides)
                post_install_result = subprocess.run(
                    post_install_command,
                    cwd=lerobot_path,
                    env=post_install_env,
                )
            else:
                post_install_result = self._run_command_as_real_user(
                    post_install_command,
                    lerobot_path,
                    env_overrides,
                )

            if post_install_result.returncode != 0:
                self.print_error(f"Sourccey {machine_profile} post-install setup failed")
                return False

            self.print_success(f"Sourccey {machine_profile} post-install setup completed")
            return True

        except Exception as e:
            self.print_error(f"Failed to run lerobot-vulcan setup: {e}")
            return False


#################################################################
# Convenience Functions
#################################################################

def check_python_version(
    project_root: Path,
    print_status: Callable,
    print_success: Callable,
    print_warning: Callable,
    print_error: Callable,
    min_major: int = 3,
    min_minor: int = 10,
    min_micro: int = 0,
) -> bool:
    """Convenience function for checking Python version"""
    manager = PythonSetupManager(
        project_root, print_status, print_success, print_warning, print_error
    )
    return manager.check_python_version(min_major, min_minor, min_micro)

def check_uv(
    project_root: Path,
    print_status: Callable,
    print_success: Callable,
    print_warning: Callable,
    print_error: Callable
) -> bool:
    """Convenience function for checking uv installation"""
    manager = PythonSetupManager(
        project_root, print_status, print_success, print_warning, print_error
    )
    return manager.check_uv()

def ensure_uv(
    project_root: Path,
    print_status: Callable,
    print_success: Callable,
    print_warning: Callable,
    print_error: Callable
) -> bool:
    """Convenience function for ensuring uv is installed."""
    manager = PythonSetupManager(
        project_root, print_status, print_success, print_warning, print_error
    )
    return manager.ensure_uv()

def setup_python_environment(
    project_root: Path,
    print_status: Callable,
    print_success: Callable,
    print_warning: Callable,
    print_error: Callable,
    desktop: bool = False,
) -> bool:
    """Convenience function for setting up Python environment"""
    manager = PythonSetupManager(
        project_root, print_status, print_success, print_warning, print_error
    )
    return manager.setup_python_environment(desktop=desktop)

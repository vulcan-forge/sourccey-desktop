use crate::modules::control::controllers::configuration::calibration_controller::{
    DesktopSerialPortInfo, DesktopTeleopCalibrationConfig, DesktopTeleopCalibrationStatus,
};
use crate::modules::control::services::remote_control::remote_command_utils::{
    format_command_for_display, resolve_uv_runtime,
};
use crate::modules::control::types::configuration::calibration_types::{
    Calibration, MotorCalibration,
};
use crate::modules::log::services::command_log_service::CommandLogService;
use crate::services::directory::directory_service::DirectoryService;
use crate::services::log::log_service::LogService;
use crate::services::process::process_service::ProcessService;
use crate::utils::windows_process::configure_tokio_command;
use sea_orm::DatabaseConnection;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tauri::AppHandle;
use tokio::process::Command;

pub struct CalibrationService;

const DESKTOP_TELEOP_ARM_TYPE: &str = "sourccey_leader";
const DESKTOP_TELEOP_LEFT_ID: &str = "sourccey_left";
const DESKTOP_TELEOP_RIGHT_ID: &str = "sourccey_right";
const DESKTOP_LIST_SERIAL_PORTS_SCRIPT: &str = r#"
import concurrent.futures
import json
from pathlib import Path
import subprocess
import sys
from serial.tools import list_ports

PROBE_SCRIPT = """
import errno
import getpass
import json
import os
from pathlib import Path
import shlex
import sys
from lerobot.motors.feetech import FeetechMotorsBus

bus = None
try:
    bus = FeetechMotorsBus(port=sys.argv[1], motors={})
    bus.connect(handshake=False)
    bus.set_baudrate(1_000_000)
    ids = [motor_id for motor_id in range(1, 13) if bus.ping(motor_id, num_retry=1) is not None]
    print(json.dumps({"motorIds": ids, "probeError": None}))
except Exception as error:
    # LeRobot wraps serial errors; preserve the underlying OS failure.
    cause = error
    while cause.__cause__ is not None:
        cause = cause.__cause__
    probe_error = str(cause).strip() or cause.__class__.__name__
    if isinstance(cause, PermissionError) or getattr(cause, "errno", None) in (errno.EACCES, errno.EPERM):
        probe_error = f"Permission denied opening {sys.argv[1]}."
        if sys.platform.startswith("linux"):
            import grp
            try:
                group = grp.getgrgid(Path(sys.argv[1]).stat().st_gid)
                username = getpass.getuser()
                if username in group.gr_mem and group.gr_gid not in os.getgroups():
                    probe_error += f" Your account already belongs to {group.gr_name}, but this desktop session still has old permissions. Restart Linux, or launch Vulcan Studio through sg {shlex.quote(group.gr_name)}."
                elif group.gr_name in ("dialout", "uucp"):
                    command = f"sudo usermod -aG {shlex.quote(group.gr_name)} {shlex.quote(username)}"
                    probe_error += f" Run {command}, then restart Linux before reopening Vulcan Studio."
            except (OSError, KeyError):
                pass
    print(json.dumps({"motorIds": [], "probeError": probe_error}))
finally:
    if bus is not None and bus.is_connected:
        try:
            bus.disconnect(disable_torque=False)
        except Exception:
            pass
"""

def device_key(port):
    resolved = str(Path(port).resolve())
    if sys.platform == "darwin" and resolved.startswith("/dev/tty."):
        return "/dev/cu." + resolved[len("/dev/tty."):]
    return resolved

ports_by_device = {}
for port in sorted(port.device for port in list_ports.comports()):
    ports_by_device.setdefault(device_key(port), port)
for stable_port in ("/dev/robotLeftArm", "/dev/robotRightArm"):
    if Path(stable_port).exists():
        ports_by_device[device_key(stable_port)] = stable_port

expected_left = set(range(1, 7))
expected_right = set(range(7, 13))

def probe(port):
    try:
        result = subprocess.run([sys.executable, "-c", PROBE_SCRIPT, port], capture_output=True, text=True, timeout=15, check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        data = json.loads(result.stdout.strip().splitlines()[-1])
    except subprocess.TimeoutExpired:
        data = {"motorIds": [], "probeError": "Motor probe timed out"}
    except Exception as error:
        data = {"motorIds": [], "probeError": str(error).strip() or error.__class__.__name__}
    found = set(data["motorIds"])
    suggested_arm = "left" if found and found.issubset(expected_left) else "right" if found and found.issubset(expected_right) else None
    return {
        "port": port,
        "motorIds": sorted(found),
        "suggestedArm": suggested_arm,
        "isComplete": found == expected_left or found == expected_right,
        "probeError": data["probeError"],
    }

with concurrent.futures.ThreadPoolExecutor(max_workers=16) as executor:
    results = list(executor.map(probe, sorted(ports_by_device.values())))
print(json.dumps(results))
"#;

impl CalibrationService {
    //----------------------------------------------------------//
    // Calibration Functions
    //----------------------------------------------------------//
    pub fn read_calibration(
        robot_type: &str,
        nickname: &str,
    ) -> Result<(Calibration, bool), String> {
        let calibration_path = DirectoryService::get_robot_calibration_path(
            robot_type,
            &format!("{}.json", nickname),
        )?;

        // Create the calibration directory if it doesn't exist
        if let Some(parent) = calibration_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }

        // If calibration file doesn't exist, create it with default values
        if !calibration_path.exists() {
            let default_calibration = Self::create_default_calibration(robot_type, nickname);
            Self::write_calibration(robot_type, nickname, default_calibration.clone())?;
            return Ok((default_calibration, true));
        }

        // Read and parse the existing calibration file
        let calibration_str = fs::read_to_string(calibration_path).map_err(|e| e.to_string())?;
        let calibration: Calibration = serde_json::from_str(&calibration_str)
            .map_err(|e| format!("Failed to parse calibration file: {}", e))?;
        Ok((calibration, true))
    }

    pub fn write_calibration(
        robot_type: &str,
        nickname: &str,
        calibration: Calibration,
    ) -> Result<(), String> {
        let calibration_path = DirectoryService::get_robot_calibration_path(
            robot_type,
            &format!("{}.json", nickname),
        )?;

        // Create the calibration directory if it doesn't exist
        if let Some(parent) = calibration_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }

        let calibration_str =
            serde_json::to_string_pretty(&calibration).map_err(|e| e.to_string())?;
        fs::write(calibration_path, calibration_str).map_err(|e| e.to_string())
    }

    pub fn get_calibration_modified_at(
        robot_type: &str,
        nickname: &str,
    ) -> Result<Option<u64>, String> {
        let calibration_path = DirectoryService::get_robot_calibration_path(
            robot_type,
            &format!("{}.json", nickname),
        )?;

        if !calibration_path.exists() {
            return Ok(None);
        }

        let metadata = fs::metadata(calibration_path).map_err(|e| e.to_string())?;
        let modified = metadata.modified().map_err(|e| e.to_string())?;
        let since_epoch = modified
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?;

        Ok(Some(since_epoch.as_millis() as u64))
    }

    pub fn rename_nickname_references(
        old_nickname: &str,
        new_nickname: &str,
    ) -> Result<(), String> {
        let old_name = Self::normalize_nickname(old_nickname);
        let new_name = Self::normalize_nickname(new_nickname);
        if old_name.is_empty() || old_name == new_name {
            return Ok(());
        }

        let cache_dir = DirectoryService::get_lerobot_cache_dir()?;
        let calibration_root = cache_dir.join("calibration");
        if !calibration_root.exists() {
            return Ok(());
        }

        let teleoperators_root = calibration_root.join("teleoperators");
        if teleoperators_root.exists() {
            for entry in fs::read_dir(&teleoperators_root).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                let source = entry.path().join(format!("{}.json", old_name));
                let target = entry.path().join(format!("{}.json", new_name));
                if source.exists() && !target.exists() {
                    fs::rename(&source, &target).map_err(|e| e.to_string())?;
                }
            }
        }

        let robots_root = calibration_root.join("robots");
        if robots_root.exists() {
            for entry in fs::read_dir(&robots_root).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                let source = entry.path().join(format!("{}.json", old_name));
                let target = entry.path().join(format!("{}.json", new_name));
                if source.exists() && !target.exists() {
                    fs::rename(&source, &target).map_err(|e| e.to_string())?;
                }
            }
        }

        Ok(())
    }

    fn normalize_nickname(nickname: &str) -> String {
        nickname.trim().trim_start_matches('@').to_string()
    }

    fn validate_path_segment(segment: &str, field_name: &str) -> Result<String, String> {
        let value = segment.trim();
        if value.is_empty() {
            return Err(format!("{} cannot be empty", field_name));
        }
        if value == "." || value == ".." {
            return Err(format!(
                "Invalid {}: relative path segment is not allowed",
                field_name
            ));
        }
        if value.contains('/') || value.contains('\\') || value.contains('\0') {
            return Err(format!(
                "Invalid {}: path separators and null bytes are not allowed",
                field_name
            ));
        }
        if cfg!(windows) && value.contains(':') {
            return Err(format!(
                "Invalid {}: ':' is not allowed in path segments",
                field_name
            ));
        }
        Ok(value.to_string())
    }

    fn get_teleop_calibration_path(teleop_type: &str, nickname: &str) -> Result<PathBuf, String> {
        let safe_teleop_type = Self::validate_path_segment(teleop_type, "teleop_type")?;
        let safe_nickname = Self::validate_path_segment(nickname, "nickname")?;
        let cache_dir = DirectoryService::get_lerobot_cache_dir()?;
        Ok(cache_dir
            .join("calibration")
            .join("teleoperators")
            .join(safe_teleop_type)
            .join(format!("{}.json", safe_nickname)))
    }

    fn desktop_teleop_calibration_paths() -> Result<(PathBuf, PathBuf), String> {
        Ok((
            Self::get_teleop_calibration_path(DESKTOP_TELEOP_ARM_TYPE, DESKTOP_TELEOP_LEFT_ID)?,
            Self::get_teleop_calibration_path(DESKTOP_TELEOP_ARM_TYPE, DESKTOP_TELEOP_RIGHT_ID)?,
        ))
    }

    pub fn desktop_get_teleop_calibration_status(
        _teleop_type: &str,
        _nickname: &str,
    ) -> Result<DesktopTeleopCalibrationStatus, String> {
        // BiSourcceyLeader delegates to two SourcceyLeader instances. The packaged
        // calibrator therefore writes one file per arm rather than a combined file
        // under the bimanual teleoperator type.
        let (left_calibration_path, right_calibration_path) =
            Self::desktop_teleop_calibration_paths()?;
        let left_calibrated = left_calibration_path.exists();
        let right_calibrated = right_calibration_path.exists();

        let modified_at = [&left_calibration_path, &right_calibration_path]
            .into_iter()
            .filter(|path| path.exists())
            .map(|path| {
                let metadata = fs::metadata(path).map_err(|e| e.to_string())?;
                let modified = metadata.modified().map_err(|e| e.to_string())?;
                let since_epoch = modified
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(|e| e.to_string())?;
                Ok(since_epoch.as_millis() as u64)
            })
            .collect::<Result<Vec<_>, String>>()?
            .into_iter()
            .max();
        let calibration_dir = left_calibration_path
            .parent()
            .map(|path| path.to_string_lossy().to_string());

        Ok(DesktopTeleopCalibrationStatus {
            is_calibrated: left_calibrated && right_calibrated,
            left_calibrated,
            right_calibrated,
            modified_at,
            calibration_path: calibration_dir,
        })
    }

    fn decode_output_text(output: &std::process::Output) -> (String, String) {
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        (stdout, stderr)
    }

    fn no_op_auto_calibration_reason(stdout: &str, stderr: &str) -> Option<String> {
        let combined = format!("{stdout}\n{stderr}").to_lowercase();
        if combined.contains("does not support auto-calibration") {
            return Some(
                "Calibration command reported that this device does not support auto-calibration."
                    .to_string(),
            );
        }
        None
    }

    fn summarize_python_exception(stdout: &str, stderr: &str) -> Option<String> {
        let combined = format!("{stdout}\n{stderr}");
        let combined_lower = combined.to_lowercase();
        if !combined_lower.contains("exception in thread")
            && !combined_lower.contains("traceback (most recent call last):")
        {
            return None;
        }

        let ignored_prefixes = [
            "traceback (most recent call last):",
            "exception in thread",
            "during handling of the above exception",
            "file \"",
        ];

        let detail = combined
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .rev()
            .find(|line| {
                let lower = line.to_lowercase();
                !ignored_prefixes
                    .iter()
                    .any(|prefix| lower.starts_with(prefix))
                    && !lower.starts_with("raise ")
                    && !lower.starts_with('^')
            });

        match detail {
            Some(line) => Some(format!(
                "Calibration command reported a Python exception: {}",
                line
            )),
            None => Some(
                "Calibration command reported a Python exception. Check logs for details."
                    .to_string(),
            ),
        }
    }

    fn validate_calibration_command_output(output: &std::process::Output) -> Result<(), String> {
        let (stdout, stderr) = Self::decode_output_text(output);
        if !output.status.success() {
            let details = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("exit status {}", output.status)
            };
            return Err(format!("Calibration command failed: {}", details));
        }

        if let Some(no_op_reason) = Self::no_op_auto_calibration_reason(&stdout, &stderr) {
            return Err(no_op_reason);
        }

        if let Some(exception_reason) = Self::summarize_python_exception(&stdout, &stderr) {
            return Err(exception_reason);
        }

        Ok(())
    }

    fn configure_calibration_command(command: &mut Command) {
        configure_tokio_command(command);
    }

    pub async fn desktop_list_serial_ports(
        app_handle: AppHandle,
    ) -> Result<Vec<DesktopSerialPortInfo>, String> {
        let runtime = resolve_uv_runtime(&app_handle)?;
        let command_parts = Self::desktop_list_serial_ports_command_args();
        let mut cmd = Command::new(&runtime.executable);
        cmd.args(&command_parts).envs(&runtime.envs);
        Self::configure_calibration_command(&mut cmd);

        cmd.current_dir(&runtime.working_dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let output = tokio::time::timeout(Duration::from_secs(90), cmd.output())
            .await
            .map_err(|_| "Serial port scan timed out. Check connected devices and try again.".to_string())?
            .map_err(|e| format!("Failed to list serial ports: {}", e))?;
        let (stdout, stderr) = Self::decode_output_text(&output);

        if !output.status.success() {
            let details = if stderr.is_empty() { stdout } else { stderr };
            return Err(format!("Failed to list serial ports: {}", details));
        }

        serde_json::from_str::<Vec<DesktopSerialPortInfo>>(&stdout)
            .map_err(|e| format!("Failed to read serial port list: {}", e))
    }

    fn desktop_list_serial_ports_command_args() -> Vec<String> {
        vec![
            "run".to_string(),
            "--no-sync".to_string(),
            "python".to_string(),
            "-c".to_string(),
            DESKTOP_LIST_SERIAL_PORTS_SCRIPT.to_string(),
        ]
    }

    fn write_process_output_logs(
        app_handle: &AppHandle,
        context: &str,
        output: &std::process::Output,
    ) {
        let (stdout, stderr) = Self::decode_output_text(output);
        if !stdout.is_empty() {
            for line in Self::format_process_output_log_lines(context, "stdout", &stdout) {
                let _ = LogService::write_app_log_line(
                    app_handle,
                    "robot-actions.log",
                    Some("calibration"),
                    &line,
                );
            }
        }
        if !stderr.is_empty() {
            for line in Self::format_process_output_log_lines(context, "stderr", &stderr) {
                let _ = LogService::write_app_log_line(
                    app_handle,
                    "robot-actions.log",
                    Some("calibration"),
                    &line,
                );
            }
        }
    }

    fn format_process_output_log_lines(
        context: &str,
        stream_name: &str,
        text: &str,
    ) -> Vec<String> {
        text.lines()
            .map(str::trim_end)
            .filter(|line| !line.is_empty())
            .enumerate()
            .map(|(index, line)| {
                if index == 0 {
                    format!("{} {}: {}", context, stream_name, line)
                } else {
                    format!("{} {} | {}", context, stream_name, line)
                }
            })
            .collect()
    }

    pub async fn desktop_auto_calibrate_teleoperator(
        app_handle: AppHandle,
        db_connection: DatabaseConnection,
        config: DesktopTeleopCalibrationConfig,
    ) -> Result<(), String> {
        let normalized_nickname = Self::normalize_nickname(&config.nickname);
        let teleop_type = config.teleop_type.trim().to_string();
        let left_arm_port = config.left_arm_port.trim().to_string();
        let right_arm_port = config.right_arm_port.trim().to_string();

        if teleop_type.is_empty() {
            return Err("teleop_type cannot be empty".to_string());
        }
        if teleop_type != "bi_sourccey_leader" {
            return Err(format!(
                "Unsupported desktop teleoperator type: {}",
                teleop_type
            ));
        }
        if left_arm_port.is_empty() {
            return Err("left_arm_port cannot be empty".to_string());
        }
        if right_arm_port.is_empty() {
            return Err("right_arm_port cannot be empty".to_string());
        }
        if normalized_nickname.is_empty() {
            return Err("nickname cannot be empty".to_string());
        }

        let start_message = format!(
            "Desktop teleoperator calibration started: nickname={}, teleop_type={}, left_arm_port={}, right_arm_port={}",
            normalized_nickname, teleop_type, left_arm_port, right_arm_port
        );
        let _ = LogService::write_app_log_line(
            &app_handle,
            "robot-actions.log",
            Some("calibration"),
            &start_message,
        );

        let runtime = resolve_uv_runtime(&app_handle)?;
        let command_parts =
            Self::desktop_teleop_calibration_command_args(&left_arm_port, &right_arm_port);
        let command_string = format_command_for_display(&command_parts);

        let mut cmd = Command::new(&runtime.executable);
        cmd.args(&command_parts).envs(&runtime.envs);
        Self::configure_calibration_command(&mut cmd);

        let child = cmd
            .current_dir(&runtime.working_dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to launch desktop teleoperator calibration: {}", e))?;
        let pid = child.id();

        let command_log_service = CommandLogService::new(db_connection.clone());
        let command_log = match command_log_service
            .add_robot_command_log(
                &command_string,
                Some(teleop_type.clone()),
                Some(normalized_nickname.clone()),
            )
            .await
        {
            Ok(log) => log,
            Err(e) => {
                eprintln!("Failed to add command log: {}", e);
                return Err(format!("Failed to add command log: {}", e));
            }
        };
        let command_log_id = command_log.id.clone();

        let output = child
            .wait_with_output()
            .await
            .map_err(|e| format!("Failed to get output: {}", e))?;
        Self::write_process_output_logs(&app_handle, "Desktop teleoperator calibrate", &output);

        if let Err(validation_error) = Self::validate_calibration_command_output(&output) {
            if let Some(pid_value) = pid {
                ProcessService::on_process_shutdown(
                    &app_handle,
                    pid_value,
                    db_connection,
                    command_log_id,
                );
            }
            let _ = LogService::write_app_log_line(
                &app_handle,
                "robot-actions.log",
                Some("calibration"),
                &format!(
                    "Desktop teleoperator calibrate failed: {}",
                    validation_error
                ),
            );
            return Err(validation_error);
        }

        if let Some(pid_value) = pid {
            ProcessService::on_process_shutdown(
                &app_handle,
                pid_value,
                db_connection,
                command_log_id,
            );
        }

        let _ = LogService::write_app_log_line(
            &app_handle,
            "robot-actions.log",
            Some("calibration"),
            "Desktop teleoperator calibrate completed successfully",
        );
        Ok(())
    }

    fn desktop_teleop_calibration_command_args(
        left_arm_port: &str,
        right_arm_port: &str,
    ) -> Vec<String> {
        vec![
            "run".to_string(),
            "--no-sync".to_string(),
            "sourccey-teleop-calibrate".to_string(),
            format!("--left-arm-port={}", left_arm_port),
            format!("--right-arm-port={}", right_arm_port),
        ]
    }

    pub async fn remote_auto_calibrate(
        app_handle: AppHandle,
        db_connection: DatabaseConnection,
        nickname: &str,
        robot_type: &str,
        full_reset: bool,
    ) -> Result<(), String> {
        let start_message = format!(
            "Remote auto calibrate started: nickname={}, robot_type={}, full_reset={}",
            nickname, robot_type, full_reset
        );
        let _ = LogService::write_app_log_line(
            &app_handle,
            "robot-actions.log",
            Some("calibration"),
            &start_message,
        );

        let runtime = resolve_uv_runtime(&app_handle)?;
        let command_parts = Self::remote_calibration_command_args(nickname, full_reset);
        let command_string = format_command_for_display(&command_parts);

        let mut cmd = Command::new(&runtime.executable);
        cmd.args(&command_parts).envs(&runtime.envs);
        Self::configure_calibration_command(&mut cmd);

        let child = cmd
            .current_dir(&runtime.working_dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to launch sourccey-calibrate: {}", e))?;
        let pid = child.id();

        // Create command log service with the provided connection
        let command_log_service = CommandLogService::new(db_connection.clone());
        let command_log = match command_log_service
            .add_robot_command_log(
                &command_string,
                Some(robot_type.to_string()),
                Some(nickname.to_string().clone()),
            )
            .await
        {
            Ok(log) => log,
            Err(e) => {
                eprintln!("Failed to add command log: {}", e);
                return Err(format!("Failed to add command log: {}", e));
            }
        };
        let command_log_id = command_log.id.clone();

        let output = child
            .wait_with_output()
            .await
            .map_err(|e| format!("Failed to get output: {}", e))?;
        Self::write_process_output_logs(&app_handle, "Remote auto calibrate", &output);

        if let Err(validation_error) = Self::validate_calibration_command_output(&output) {
            if let Some(pid_value) = pid {
                ProcessService::on_process_shutdown(
                    &app_handle,
                    pid_value,
                    db_connection,
                    command_log_id,
                );
            }
            let _ = LogService::write_app_log_line(
                &app_handle,
                "robot-actions.log",
                Some("calibration"),
                &format!("Remote auto calibrate failed: {}", validation_error),
            );
            return Err(validation_error);
        }

        if let Some(pid_value) = pid {
            ProcessService::on_process_shutdown(
                &app_handle,
                pid_value,
                db_connection,
                command_log_id,
            );
        }
        let _ = LogService::write_app_log_line(
            &app_handle,
            "robot-actions.log",
            Some("calibration"),
            "Remote auto calibrate completed successfully",
        );
        Ok(())
    }

    fn remote_calibration_command_args(nickname: &str, full_reset: bool) -> Vec<String> {
        let mut args = vec![
            "run".to_string(),
            "--no-sync".to_string(),
            "sourccey-calibrate".to_string(),
            format!("--id={}", Self::normalize_nickname(nickname)),
        ];
        if full_reset {
            args.push("--full-reset".to_string());
            args.push("--yes".to_string());
        }
        args
    }

    //------------------------------------------------------------//
    // Default Calibration Functions
    //------------------------------------------------------------//
    pub fn create_default_calibration(_robot_type: &str, _nickname: &str) -> Calibration {
        Calibration {
            motors: HashMap::new(),
        }
    }
}

#[cfg(test)]
#[path = "tests/calibration_service_tests.rs"]
mod calibration_service_tests;

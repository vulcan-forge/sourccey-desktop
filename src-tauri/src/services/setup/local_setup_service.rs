use lazy_static::lazy_static;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::ffi::OsString;
use std::fs;
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::services::directory::directory_service::DirectoryService;
use crate::services::environment::build_service::BuildService;
use crate::services::log::log_service::LogService;
use crate::utils::windows_process::configure_std_command;

pub struct LocalSetupService;

#[derive(Clone, Serialize)]
pub struct SetupProgress {
    pub step: String,
    pub status: String,
    pub message: Option<String>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSetupProgress {
    pub running: bool,
    pub action: Option<String>,
    pub step: Option<String>,
    pub status: Option<String>,
    pub percent: u8,
    pub message: Option<String>,
    pub error: Option<String>,
    pub started_at: Option<u64>,
    pub step_started_at: Option<u64>,
    pub log: Vec<String>,
}

#[derive(Clone, Serialize)]
pub struct SetupStatus {
    pub installed: bool,
    pub missing: Vec<String>,
}

#[derive(Clone, Serialize)]
pub struct DesktopExtrasStatus {
    pub installed: bool,
    pub missing: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LerobotUpdateStatus {
    pub state: LerobotReleaseState,
    pub up_to_date: bool,
    pub current_commit: Option<String>,
    pub latest_commit: Option<String>,
    pub current_tag: Option<String>,
    pub latest_tag: Option<String>,
    pub message: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LerobotReleaseState {
    UpToDate,
    UpdateAvailable,
    CustomBuild,
    Unknown,
}

#[derive(Clone, Deserialize)]
struct UpdaterManifest {
    pub modules: Option<ModulesManifest>,
}

#[derive(Clone, Deserialize)]
struct ModulesManifest {
    #[serde(rename = "lerobot-vulcan")]
    pub lerobot_vulcan: Option<LerobotModuleManifest>,
}

#[derive(Clone, Deserialize)]
struct LerobotModuleManifest {
    pub commit: Option<String>,
    pub tag: Option<String>,
    pub zip_url: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct LerobotCommitMarker {
    pub commit: String,
    pub tag: Option<String>,
}

#[derive(Clone)]
struct LerobotTagCacheEntry {
    fetched_at: Instant,
    latest_tag: Option<LatestLerobotTagInfo>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct LatestLerobotTagInfo {
    name: String,
    commit_sha: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ManifestLerobotReleaseInfo {
    tag: Option<String>,
    commit: Option<String>,
    zip_url: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CurrentLerobotReleaseSource {
    GitTagged,
    GitUntagged,
    Marker,
    Missing,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CurrentLerobotReleaseInfo {
    source: CurrentLerobotReleaseSource,
    tag: Option<String>,
    commit: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct SimpleSemver {
    major: u64,
    minor: u64,
    patch: u64,
}

lazy_static! {
    static ref LEROBOT_TAG_CACHE: Mutex<Option<LerobotTagCacheEntry>> = Mutex::new(None);
    static ref DESKTOP_SETUP_PROGRESS: Mutex<DesktopSetupProgress> =
        Mutex::new(DesktopSetupProgress::default());
}

impl LocalSetupService {
    /// Local identity only: opening Packages must not contact release servers.
    pub fn package_identity(app: &AppHandle) -> serde_json::Value {
        let release = Self::resolve_current_lerobot_release_info(app);
        serde_json::json!({"version": release.tag, "revision": release.commit,
            "development": BuildService::is_dev_mode()})
    }

    pub fn remove_package(app: &AppHandle) -> Result<(), String> {
        if BuildService::is_dev_mode() {
            return Err("Development checkouts are managed in your source tree and cannot be removed here.".into());
        }
        let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let runtime = root.join("modules/lerobot-vulcan");
        if runtime.exists() {
            if fs::symlink_metadata(&runtime).map_err(|e| e.to_string())?.file_type().is_symlink() {
                return Err("Refusing to remove a linked runtime.".into());
            }
            fs::remove_dir_all(runtime).map_err(|e| e.to_string())?;
        }
        for name in ["lerobot_vulcan_installed", "lerobot_vulcan_commit.json", "lerobot_vulcan_desktop_extras_installed"] {
            let path = root.join("setup").join(name);
            if path.exists() { fs::remove_file(path).map_err(|e| e.to_string())?; }
        }
        Ok(())
    }

    const SOURCCEY_DESKTOP_RUNTIME_EXTRA: &str = "sourccey-desktop";
    // Desktop AI content combines the Sourccey controller profile with XVLA.
    const SOURCCEY_DESKTOP_EXTRA: &str = "sourccey-desktop,xvla";
    const XVLA_TRANSFORMERS_REQUIREMENT: &str = "transformers>=5.4.0,<5.6.0";

    pub fn desktop_setup_progress() -> DesktopSetupProgress {
        DESKTOP_SETUP_PROGRESS
            .lock()
            .map(|progress| progress.clone())
            .unwrap_or_default()
    }

    pub fn begin_desktop_setup(action: &str) -> Result<(), String> {
        let mut progress = DESKTOP_SETUP_PROGRESS
            .lock()
            .map_err(|_| "Desktop runtime progress state is unavailable".to_string())?;
        if progress.running {
            return Err("A desktop runtime operation is already running.".to_string());
        }
        let now = Self::unix_timestamp_ms();
        *progress = DesktopSetupProgress {
            running: true,
            action: Some(action.to_string()),
            started_at: Some(now),
            step_started_at: Some(now),
            ..DesktopSetupProgress::default()
        };
        Ok(())
    }

    pub fn finish_desktop_setup(result: &Result<(), String>) {
        if let Ok(mut progress) = DESKTOP_SETUP_PROGRESS.lock() {
            progress.running = false;
            match result {
                Ok(()) => {
                    progress.percent = 100;
                    progress.step = Some("complete".to_string());
                    progress.status = Some("success".to_string());
                    progress.error = None;
                }
                Err(error) => {
                    progress.status = Some("error".to_string());
                    progress.error = Some(error.clone());
                    progress.message = Some(error.clone());
                }
            }
        }
    }

    fn unix_timestamp_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }

    fn desktop_step_percent(step: &str, status: &str) -> u8 {
        match (step, status) {
            ("reset", "started") => 1,
            ("reset", "success") => 5,
            ("download", "started") => 7,
            ("download", "success") => 20,
            ("extract", "started") => 22,
            ("extract", "success") => 30,
            ("uv", "started") => 32,
            ("uv", "success") => 38,
            ("venv", "started") => 40,
            ("venv", "success") => 50,
            ("deps", "started") => 52,
            ("deps", "success") => 90,
            ("post-install", "started") => 91,
            ("post-install", "success") => 94,
            ("protobuf", "success") => 97,
            ("complete", "success") => 100,
            _ => 0,
        }
    }

    fn record_desktop_progress(update: &SetupProgress) {
        let Ok(mut progress) = DESKTOP_SETUP_PROGRESS.lock() else {
            return;
        };
        if !progress.running {
            return;
        }
        if update.status == "log" {
            if let Some(message) = update.message.as_ref() {
                progress.log.push(message.clone());
                if progress.log.len() > 2_000 {
                    progress.log.remove(0);
                }
            }
            return;
        }
        if progress.step.as_deref() != Some(update.step.as_str()) && update.status == "started" {
            progress.step_started_at = Some(Self::unix_timestamp_ms());
        }
        progress.step = Some(update.step.clone());
        progress.status = Some(update.status.clone());
        progress.message = update.message.clone();
        let percent = Self::desktop_step_percent(&update.step, &update.status);
        if percent > 0 {
            progress.percent = percent;
        }
    }

    fn record_desktop_log(message: String) {
        Self::record_desktop_progress(&SetupProgress {
            step: "log".to_string(),
            status: "log".to_string(),
            message: Some(message),
        });
    }

    pub fn resolve_uv_binary(app_handle: &AppHandle) -> Result<PathBuf, String> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data directory: {}", e))?;
        Self::ensure_uv_binary(app_handle, &app_data_dir)
    }

    const DEFAULT_UPDATER_URL: &str =
        "https://sourccey.nyc3.digitaloceanspaces.com/updater/sourccey-desktop/latest.json";
    const DEFAULT_LEROBOT_TAGS_URL: &str =
        "https://api.github.com/repos/vulcan-forge/lerobot-vulcan/tags?per_page=100";
    const LEROBOT_TAG_CACHE_TTL: Duration = Duration::from_secs(300);
    const UV_VENV_PYTHON_VERSION: &str = "3.12";
    pub fn check_status(app_handle: &AppHandle) -> Result<SetupStatus, String> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data directory: {}", e))?;

        let setup_dir = app_data_dir.join("setup");
        let marker_path = setup_dir.join("lerobot_vulcan_installed");
        let install_root = if BuildService::is_dev_mode() {
            DirectoryService::get_current_dir_dev()?.join("modules")
        } else {
            app_data_dir.join("modules")
        };
        let lerobot_dir = install_root.join("lerobot-vulcan");
        let python_path = Self::python_path_for(&lerobot_dir);

        let mut missing = Vec::new();
        if !lerobot_dir.exists() {
            missing.push("modules/lerobot-vulcan".to_string());
        }
        if !Self::python_path_is_usable(&python_path) {
            missing.push("lerobot-vulcan/.venv".to_string());
        }
        if !Self::teleop_calibration_is_usable(&python_path) {
            missing.push("sourccey-teleop-calibrate (repair or update the runtime)".to_string());
        }
        if !marker_path.exists() {
            missing.push("setup marker".to_string());
        }

        Ok(SetupStatus {
            installed: missing.is_empty(),
            missing,
        })
    }

    pub fn check_desktop_extras(app_handle: &AppHandle) -> Result<DesktopExtrasStatus, String> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data directory: {}", e))?;

        let setup_dir = app_data_dir.join("setup");
        let marker_path = Self::desktop_extras_marker_path(&setup_dir);
        let lerobot_dir = if BuildService::is_dev_mode() {
            DirectoryService::get_current_dir_dev()?
                .join("modules")
                .join("lerobot-vulcan")
        } else {
            app_data_dir.join("modules").join("lerobot-vulcan")
        };
        let python_path = Self::python_path_for(&lerobot_dir);

        let mut missing = Vec::new();
        if !lerobot_dir.exists() {
            missing.push("modules/lerobot-vulcan".to_string());
        }
        if !Self::python_path_is_usable(&python_path) {
            missing.push("lerobot-vulcan/.venv".to_string());
        }
        if !marker_path.exists() {
            missing.push("desktop extras marker".to_string());
        }
        if Self::python_path_is_usable(&python_path)
            && !Self::python_can_import(&python_path, "transformers")
        {
            missing.push("xvla bindings".to_string());
        }

        Ok(DesktopExtrasStatus {
            installed: missing.is_empty(),
            missing,
        })
    }

    pub fn run_setup(app_handle: &AppHandle, force: bool) -> Result<(), String> {
        let emit = |progress: SetupProgress| {
            Self::record_desktop_progress(&progress);
            let _ = app_handle.emit("setup:progress", progress);
        };
        if let Ok(status) = Self::check_status(app_handle) {
            // Reinstalling dependencies from stale source only reinstalls the old
            // package pin. Refresh packaged source when required commands are missing.
            if !status.installed && !BuildService::is_dev_mode() {
                return Self::reset_modules(app_handle);
            }
            if status.installed && !force {
                Self::emit_step(
                    Some(&emit),
                    "complete",
                    "success",
                    Some("Setup already complete".to_string()),
                );
                return Ok(());
            }
            if status.installed && force {
                let result = Self::reinstall_dependencies(app_handle, Some(&emit));
                if let Err(error) = &result {
                    Self::write_setup_log(app_handle, error);
                }
                return result;
            }
        }
        if let Err(error) = Self::ensure_installed(app_handle, Some(&emit), false, None) {
            Self::write_setup_log(app_handle, &error);
            return Err(error);
        }
        Ok(())
    }

    pub fn check_lerobot_update(app_handle: &AppHandle) -> Result<LerobotUpdateStatus, String> {
        let current_release = Self::resolve_current_lerobot_release_info(app_handle);
        let latest_release = Self::resolve_latest_lerobot_tag();
        let manifest_release = match Self::read_manifest_lerobot_release_info() {
            Ok(release) => release,
            Err(error) => {
                eprintln!(
                    "[setup] Failed to read updater manifest release metadata: {}",
                    error
                );
                None
            }
        };
        let latest_tag = latest_release.as_ref().map(|release| release.name.clone());
        let latest_commit = latest_release
            .as_ref()
            .and_then(|release| release.commit_sha.clone())
            .or_else(|| {
                manifest_release
                    .as_ref()
                    .and_then(|release| release.commit.clone())
            });
        let (state, message) = Self::resolve_lerobot_release_state(
            &current_release,
            latest_release.as_ref(),
            manifest_release.as_ref(),
            Self::check_status(app_handle)?.installed,
        );
        let up_to_date = matches!(state, LerobotReleaseState::UpToDate);

        Ok(LerobotUpdateStatus {
            state,
            up_to_date,
            current_commit: current_release.commit,
            latest_commit,
            current_tag: current_release.tag,
            latest_tag,
            message,
        })
    }

    pub fn reset_modules(app_handle: &AppHandle) -> Result<(), String> {
        let emit = |progress: SetupProgress| {
            Self::record_desktop_progress(&progress);
            let _ = app_handle.emit("setup:progress", progress);
        };

        let latest_release = Self::fetch_latest_lerobot_tag_from_api()?
            .ok_or_else(|| "No valid vulcan/* semantic-version tag was found".to_string())?;
        let release_zip_url = if BuildService::is_dev_mode() {
            None
        } else {
            let manifest_release = Self::read_manifest_lerobot_release_info()?
                .ok_or_else(|| "latest.json is missing modules.lerobot-vulcan".to_string())?;
            Some(Self::select_latest_lerobot_archive_url(
                &latest_release,
                &manifest_release,
                std::env::var("SOURCCEY_LEROBOT_ZIP_URL").ok().as_deref(),
            )?)
        };

        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data directory: {}", e))?;
        let setup_dir = app_data_dir.join("setup");
        let marker_path = setup_dir.join("lerobot_vulcan_installed");
        let desktop_extras_marker = Self::desktop_extras_marker_path(&setup_dir);
        let commit_marker = setup_dir.join("lerobot_vulcan_commit.json");

        let install_root = if BuildService::is_dev_mode() {
            DirectoryService::get_current_dir_dev()?.join("modules")
        } else {
            app_data_dir.join("modules")
        };
        let lerobot_dir = install_root.join("lerobot-vulcan");

        if BuildService::is_dev_mode() {
            Self::emit_step(
                Some(&emit),
                "reset",
                "started",
                Some(format!(
                    "Checking out newest lerobot-vulcan runtime tag {}",
                    latest_release.name
                )),
            );
            let repo_root = install_root.parent().ok_or_else(|| {
                format!("Unable to resolve app repository from {:?}", install_root)
            })?;
            Self::run_git_command(
                &[
                    "submodule",
                    "update",
                    "--init",
                    "--checkout",
                    "modules/lerobot-vulcan",
                ],
                repo_root,
                "git restore app-pinned lerobot-vulcan runtime",
            )?;
            Self::run_git_command(
                &["fetch", "--tags", "--prune"],
                &lerobot_dir,
                "git fetch tags",
            )?;
            let already_contains_release = latest_release
                .commit_sha
                .as_deref()
                .is_some_and(|commit| Self::git_head_contains_commit(&lerobot_dir, commit));
            if !already_contains_release {
                Self::run_git_command(
                    &[
                        "checkout",
                        "--detach",
                        "--force",
                        latest_release.name.as_str(),
                    ],
                    &lerobot_dir,
                    "git checkout newest vulcan tag",
                )?;
            }
        } else {
            Self::emit_step(
                Some(&emit),
                "reset",
                "started",
                Some(format!(
                    "Installing newest lerobot-vulcan runtime tag {}",
                    latest_release.name
                )),
            );
            // Download and validate source before replacing the installed runtime.
            let staged_dir = Self::stage_lerobot_archive(
                release_zip_url.as_deref().expect("packaged release URL"),
                &setup_dir,
                Some(&emit),
            )?;
            fs::create_dir_all(&install_root).map_err(|e| e.to_string())?;
            if lerobot_dir.exists() {
                fs::remove_dir_all(&lerobot_dir)
                    .map_err(|e| format!("Failed to remove lerobot-vulcan: {}", e))?;
            }
            fs::rename(staged_dir, &lerobot_dir)
                .map_err(|e| format!("Failed to install runtime source: {}", e))?;
        }

        if marker_path.exists() {
            fs::remove_file(&marker_path)
                .map_err(|e| format!("Failed to remove setup marker: {}", e))?;
        }

        if desktop_extras_marker.exists() {
            fs::remove_file(&desktop_extras_marker)
                .map_err(|e| format!("Failed to remove desktop extras marker: {}", e))?;
        }
        if commit_marker.exists() {
            fs::remove_file(&commit_marker)
                .map_err(|e| format!("Failed to remove commit marker: {}", e))?;
        }

        Self::emit_step(
            Some(&emit),
            "reset",
            "success",
            Some("Reset complete. Reinstalling modules.".to_string()),
        );

        let install_result = if BuildService::is_dev_mode() {
            Self::reinstall_dependencies(app_handle, Some(&emit))
        } else {
            Self::ensure_installed(app_handle, Some(&emit), false, release_zip_url.as_deref())
        };
        if let Err(error) = install_result {
            Self::write_setup_log(app_handle, &error);
            return Err(error);
        }
        Ok(())
    }

    pub fn run_desktop_extras(app_handle: &AppHandle) -> Result<(), String> {
        let emit = |progress: SetupProgress| {
            Self::record_desktop_progress(&progress);
            let _ = app_handle.emit("setup:desktop-extras-progress", progress);
        };
        let result = (|| {
            let app_data_dir = app_handle
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to get app data directory: {}", e))?;

            let setup_dir = app_data_dir.join("setup");
            let marker_path = Self::desktop_extras_marker_path(&setup_dir);
            let lerobot_dir = if BuildService::is_dev_mode() {
                DirectoryService::get_current_dir_dev()?
                    .join("modules")
                    .join("lerobot-vulcan")
            } else {
                app_data_dir.join("modules").join("lerobot-vulcan")
            };

            if !lerobot_dir.exists() {
                let message = "lerobot-vulcan not found. Run the initial setup first.".to_string();
                Self::emit_step(Some(&emit), "check", "error", Some(message.clone()));
                return Err(message);
            }

            fs::create_dir_all(&setup_dir)
                .map_err(|e| format!("Failed to create setup directory: {}", e))?;

            Self::emit_step(
                Some(&emit),
                "uv",
                "started",
                Some("Preparing uv runtime".to_string()),
            );
            let uv_target = Self::ensure_uv_binary(app_handle, &app_data_dir).map_err(|e| {
                Self::emit_step(Some(&emit), "uv", "error", Some(e.clone()));
                e
            })?;
            Self::emit_step(Some(&emit), "uv", "success", None);

            let python_path = Self::ensure_virtual_env_ready(
                &uv_target,
                &lerobot_dir,
                Some(&emit),
                "Using existing virtual environment",
                "Repairing virtual environment",
            )
            .map_err(|e| {
                Self::emit_step(Some(&emit), "venv", "error", Some(e.clone()));
                e
            })?;

            Self::emit_step(
                Some(&emit),
                "deps",
                "started",
                Some("Installing Sourccey desktop AI modules".to_string()),
            );
            Self::install_lerobot_extra(
                &uv_target,
                &lerobot_dir,
                &python_path,
                Self::SOURCCEY_DESKTOP_EXTRA,
            )
            .map_err(|e| {
                Self::emit_step(Some(&emit), "deps", "error", Some(e.clone()));
                e
            })?;
            Self::emit_step(Some(&emit), "deps", "success", None);

            Self::run_sourccey_post_install(&python_path, &lerobot_dir, "desktop").map_err(
                |e| {
                    Self::emit_step(Some(&emit), "post-install", "error", Some(e.clone()));
                    e
                },
            )?;
            Self::emit_step(Some(&emit), "post-install", "success", None);

            Self::emit_step(
                Some(&emit),
                "xvla",
                "started",
                Some("Verifying XVLA bindings".to_string()),
            );
            if let Some(first_import_error) =
                Self::python_import_error(&python_path, "transformers")
            {
                Self::emit_step(
                    Some(&emit),
                    "xvla",
                    "started",
                    Some(format!(
                        "Transformers import failed; repairing the XVLA dependency. {}",
                        first_import_error
                    )),
                );
                Self::repair_transformers_dependency(&uv_target, &lerobot_dir, &python_path)
                    .map_err(|error| {
                        Self::emit_step(Some(&emit), "xvla", "error", Some(error.clone()));
                        error
                    })?;

                if let Some(import_error) = Self::python_import_error(&python_path, "transformers")
                {
                    let message = format!(
                        "XVLA bindings are still unavailable after reinstalling {}. {}",
                        Self::XVLA_TRANSFORMERS_REQUIREMENT,
                        import_error
                    );
                    Self::emit_step(Some(&emit), "xvla", "error", Some(message.clone()));
                    return Err(message);
                }
            }
            Self::emit_step(Some(&emit), "xvla", "success", None);

            fs::write(&marker_path, "ok")
                .map_err(|e| format!("Failed to write desktop extras marker: {}", e))?;

            Self::emit_step(
                Some(&emit),
                "complete",
                "success",
                Some("Desktop AI modules installed".to_string()),
            );
            Ok(())
        })();

        if let Err(error) = &result {
            Self::write_setup_log(app_handle, error);
        }

        result
    }

    fn ensure_installed(
        app_handle: &AppHandle,
        emit: Option<&dyn Fn(SetupProgress)>,
        show_dialogs: bool,
        zip_url_override: Option<&str>,
    ) -> Result<(), String> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data directory: {}", e))?;

        let setup_dir = app_data_dir.join("setup");
        let marker_path = setup_dir.join("lerobot_vulcan_installed");
        let install_root = if BuildService::is_dev_mode() {
            DirectoryService::get_current_dir_dev()?.join("modules")
        } else {
            app_data_dir.join("modules")
        };
        let lerobot_dir = install_root.join("lerobot-vulcan");
        let python_path = Self::python_path_for(&lerobot_dir);

        if marker_path.exists()
            && Self::python_path_is_usable(&python_path)
            && Self::teleop_calibration_is_usable(&python_path)
        {
            DirectoryService::set_project_root_override(app_data_dir);
            return Ok(());
        }

        if show_dialogs {
            app_handle
                .dialog()
                .message("Setting up local robot runtime. This may take a few minutes.")
                .title("Setting Up")
                .kind(MessageDialogKind::Info)
                .show(|_| {});
        }

        fs::create_dir_all(&setup_dir)
            .map_err(|e| format!("Failed to create setup directory: {}", e))?;

        // An override is supplied only after reset_modules staged that release.
        let mut downloaded_zip_url = zip_url_override.map(ToOwned::to_owned);
        if !lerobot_dir.exists() {
            let zip_url = match zip_url_override {
                Some(url) => url.to_string(),
                None => Self::latest_published_lerobot_archive_url()?,
            };
            let staged_dir = Self::stage_lerobot_archive(&zip_url, &setup_dir, emit)?;
            fs::create_dir_all(&install_root).map_err(|e| e.to_string())?;
            fs::rename(staged_dir, &lerobot_dir)
                .map_err(|e| format!("Failed to install runtime source: {}", e))?;
            downloaded_zip_url = Some(zip_url);
        } else {
            Self::emit_step(
                emit,
                "download",
                "success",
                Some("Runtime source is ready".to_string()),
            );
            Self::emit_step(emit, "extract", "success", None);
        }

        Self::emit_step(
            emit,
            "uv",
            "started",
            Some("Installing uv runtime".to_string()),
        );
        let uv_target = Self::ensure_uv_binary(app_handle, &app_data_dir).map_err(|e| {
            Self::emit_step(emit, "uv", "error", Some(e.clone()));
            e
        })?;
        Self::emit_step(emit, "uv", "success", None);

        Self::emit_step(
            emit,
            "venv",
            "started",
            Some("Creating virtual environment".to_string()),
        );
        Self::remove_virtual_env_dir(&lerobot_dir).map_err(|e| {
            Self::emit_step(emit, "venv", "error", Some(e.clone()));
            e
        })?;
        let venv_args = Self::uv_venv_args();
        Self::run_command(&uv_target, &venv_args, &lerobot_dir, "uv venv").map_err(|e| {
            Self::emit_step(emit, "venv", "error", Some(e.clone()));
            e
        })?;
        if !Self::python_path_is_usable(&python_path) {
            let error = format!(
                "Created virtual environment is not usable at {}",
                python_path.display()
            );
            Self::emit_step(emit, "venv", "error", Some(error.clone()));
            return Err(error);
        }
        Self::emit_step(emit, "venv", "success", None);

        Self::emit_step(
            emit,
            "deps",
            "started",
            Some("Installing Sourccey desktop runtime".to_string()),
        );
        Self::install_lerobot_extra(
            &uv_target,
            &lerobot_dir,
            &python_path,
            Self::SOURCCEY_DESKTOP_RUNTIME_EXTRA,
        )
        .map_err(|e| {
            Self::emit_step(emit, "deps", "error", Some(e.clone()));
            e
        })?;
        Self::emit_step(emit, "deps", "success", None);

        Self::run_sourccey_post_install(&python_path, &lerobot_dir, "desktop").map_err(|e| {
            Self::emit_step(emit, "post-install", "error", Some(e.clone()));
            e
        })?;
        Self::emit_step(emit, "post-install", "success", None);

        Self::emit_step(
            emit,
            "protobuf",
            "success",
            Some("Using protobuf bindings bundled with lerobot-robot-sourccey".to_string()),
        );

        fs::write(&marker_path, "ok")
            .map_err(|e| format!("Failed to write setup marker: {}", e))?;

        Self::persist_current_lerobot_marker(&setup_dir, app_handle, downloaded_zip_url.as_deref());

        DirectoryService::set_project_root_override(app_data_dir);

        if show_dialogs {
            app_handle
                .dialog()
                .message("Local robot runtime setup complete.")
                .title("Setup Complete")
                .kind(MessageDialogKind::Info)
                .show(|_| {});
        }

        Self::emit_step(
            emit,
            "complete",
            "success",
            Some("Setup complete".to_string()),
        );

        Ok(())
    }

    fn latest_published_lerobot_archive_url() -> Result<String, String> {
        let latest = Self::fetch_latest_lerobot_tag_from_api()?
            .ok_or_else(|| "No valid vulcan/* semantic-version tag was found".to_string())?;
        let manifest = Self::read_manifest_lerobot_release_info()?
            .ok_or_else(|| "latest.json is missing modules.lerobot-vulcan".to_string())?;
        Self::select_latest_lerobot_archive_url(
            &latest,
            &manifest,
            std::env::var("SOURCCEY_LEROBOT_ZIP_URL").ok().as_deref(),
        )
    }

    fn stage_lerobot_archive(
        zip_url: &str,
        setup_dir: &Path,
        emit: Option<&dyn Fn(SetupProgress)>,
    ) -> Result<PathBuf, String> {
        fs::create_dir_all(setup_dir).map_err(|e| e.to_string())?;
        Self::emit_step(
            emit,
            "download",
            "started",
            Some("Downloading released robot runtime".to_string()),
        );
        let zip_path = setup_dir.join("lerobot-vulcan.zip");
        Self::download_file(zip_url, &zip_path).map_err(|e| {
            Self::emit_step(emit, "download", "error", Some(e.clone()));
            e
        })?;
        Self::emit_step(emit, "download", "success", None);

        let enforce_checksum = std::env::var("SOURCCEY_ENFORCE_LEROBOT_CHECKSUM")
            .ok()
            .map(|v| {
                let normalized = v.trim().to_ascii_lowercase();
                normalized == "1" || normalized == "true" || normalized == "yes"
            })
            .unwrap_or(false);
        if enforce_checksum {
            Self::emit_step(
                emit,
                "verify",
                "started",
                Some("Verifying lerobot-vulcan archive integrity".to_string()),
            );
            let expected_sha256 = Self::resolve_lerobot_zip_sha256(&zip_url).map_err(|e| {
                Self::emit_step(emit, "verify", "error", Some(e.clone()));
                e
            })?;
            Self::verify_file_sha256(&zip_path, &expected_sha256).map_err(|e| {
                Self::emit_step(emit, "verify", "error", Some(e.clone()));
                e
            })?;
            Self::emit_step(emit, "verify", "success", None);
        } else {
            Self::emit_step(
                emit,
                "verify",
                "success",
                Some(
                    "Checksum verification skipped (SOURCCEY_ENFORCE_LEROBOT_CHECKSUM is disabled)"
                        .to_string(),
                ),
            );
        }

        Self::emit_step(
            emit,
            "extract",
            "started",
            Some("Extracting robot runtime".to_string()),
        );
        let staged_dir = Self::stage_lerobot_source(&zip_path, &setup_dir.join("runtime-staging"))?;
        Self::emit_step(emit, "extract", "success", None);
        Ok(staged_dir)
    }

    fn stage_lerobot_source(zip_path: &Path, staging_root: &Path) -> Result<PathBuf, String> {
        if staging_root.exists() {
            fs::remove_dir_all(staging_root).map_err(|e| e.to_string())?;
        }
        Self::extract_zip(zip_path, staging_root)?;
        let source = staging_root.join("lerobot-vulcan");
        for required in ["pyproject.toml", "uv.lock", "src/lerobot/__init__.py"] {
            if !source.join(required).is_file() {
                return Err(format!(
                    "Runtime archive is missing lerobot-vulcan/{}",
                    required
                ));
            }
        }
        Ok(source)
    }

    fn read_updater_manifest() -> Result<UpdaterManifest, String> {
        let url = std::env::var("SOURCCEY_UPDATER_URL")
            .unwrap_or_else(|_| Self::DEFAULT_UPDATER_URL.to_string());
        let response = reqwest::blocking::get(&url)
            .map_err(|e| format!("Failed to download updater manifest: {}", e))?;
        if !response.status().is_success() {
            return Err(format!(
                "Updater manifest download failed ({}): {}",
                response.status(),
                url
            ));
        }
        response
            .json()
            .map_err(|e| format!("Invalid updater manifest JSON: {}", e))
    }

    fn read_manifest_lerobot_release_info() -> Result<Option<ManifestLerobotReleaseInfo>, String> {
        let manifest = Self::read_updater_manifest()?;
        Ok(manifest
            .modules
            .and_then(|modules| modules.lerobot_vulcan)
            .map(|module| ManifestLerobotReleaseInfo {
                tag: module.tag.and_then(|tag| Self::normalize_vulcan_tag(&tag)),
                commit: module
                    .commit
                    .and_then(|commit| Self::normalize_git_commit_sha(&commit)),
                zip_url: module
                    .zip_url
                    .map(|url| url.trim().to_string())
                    .filter(|url| !url.is_empty()),
            }))
    }

    fn select_latest_lerobot_archive_url(
        latest_release: &LatestLerobotTagInfo,
        manifest_release: &ManifestLerobotReleaseInfo,
        configured_zip_url: Option<&str>,
    ) -> Result<String, String> {
        let manifest_tag = manifest_release
            .tag
            .as_deref()
            .ok_or_else(|| "latest.json is missing modules.lerobot-vulcan.tag".to_string())?;
        if manifest_tag != latest_release.name {
            return Err(format!(
                "Newest lerobot-vulcan runtime tag {} has not been published in latest.json yet (manifest has {}).",
                latest_release.name, manifest_tag
            ));
        }

        let zip_url = configured_zip_url
            .map(str::trim)
            .filter(|url| !url.is_empty())
            .map(ToOwned::to_owned)
            .or_else(|| manifest_release.zip_url.clone())
            .ok_or_else(|| "latest.json is missing modules.lerobot-vulcan.zip_url".to_string())?;
        let archive_tag = Self::lerobot_tag_from_zip_url(&zip_url).ok_or_else(|| {
            format!(
                "lerobot-vulcan runtime archive URL does not identify a vulcan release tag: {}",
                zip_url
            )
        })?;
        if archive_tag != latest_release.name {
            return Err(format!(
                "lerobot-vulcan runtime archive is for {}, but the newest release is {}.",
                archive_tag, latest_release.name
            ));
        }
        Ok(zip_url)
    }

    fn resolve_latest_lerobot_tag() -> Option<LatestLerobotTagInfo> {
        let now = Instant::now();
        let mut cache_guard = match LEROBOT_TAG_CACHE.lock() {
            Ok(guard) => guard,
            Err(_) => {
                return Self::fetch_latest_lerobot_tag_from_api().ok().flatten();
            }
        };

        match Self::resolve_latest_tag_with_cache(&mut cache_guard, now, || {
            Self::fetch_latest_lerobot_tag_from_api()
        }) {
            Ok(tag) => tag,
            Err(error) => {
                eprintln!("[setup] Failed to resolve latest lerobot tag: {}", error);
                None
            }
        }
    }

    fn resolve_latest_tag_with_cache<F>(
        cache: &mut Option<LerobotTagCacheEntry>,
        now: Instant,
        fetch_latest_tag: F,
    ) -> Result<Option<LatestLerobotTagInfo>, String>
    where
        F: FnOnce() -> Result<Option<LatestLerobotTagInfo>, String>,
    {
        if let Some(entry) = cache.as_ref() {
            if now.duration_since(entry.fetched_at) <= Self::LEROBOT_TAG_CACHE_TTL {
                return Ok(entry.latest_tag.clone());
            }
        }

        let latest_tag = fetch_latest_tag()?;
        *cache = Some(LerobotTagCacheEntry {
            fetched_at: now,
            latest_tag: latest_tag.clone(),
        });
        Ok(latest_tag)
    }

    fn fetch_latest_lerobot_tag_from_api() -> Result<Option<LatestLerobotTagInfo>, String> {
        let url = std::env::var("SOURCCEY_LEROBOT_TAGS_URL")
            .unwrap_or_else(|_| Self::DEFAULT_LEROBOT_TAGS_URL.to_string());

        let client = reqwest::blocking::Client::builder()
            .build()
            .map_err(|e| format!("Failed to create HTTP client for lerobot tags: {}", e))?;
        let response = client
            .get(&url)
            .header(
                reqwest::header::USER_AGENT,
                "VulcanStudio/lerobot-tag-check",
            )
            .send()
            .map_err(|e| format!("Failed to download lerobot tags: {}", e))?;

        if !response.status().is_success() {
            return Err(format!(
                "Lerobot tag request failed ({}): {}",
                response.status(),
                url
            ));
        }

        let payload: serde_json::Value = response
            .json()
            .map_err(|e| format!("Invalid lerobot tags payload: {}", e))?;
        let tags = Self::extract_tag_infos_from_value(&payload);
        Ok(Self::select_latest_vulcan_tag(tags))
    }

    fn extract_tag_infos_from_value(value: &serde_json::Value) -> Vec<LatestLerobotTagInfo> {
        match value {
            serde_json::Value::Array(items) => items
                .iter()
                .filter_map(|item| {
                    if let Some(name) = item.as_str() {
                        let normalized_name = name.trim().to_string();
                        if normalized_name.is_empty() {
                            return None;
                        }
                        return Some(LatestLerobotTagInfo {
                            name: normalized_name,
                            commit_sha: None,
                        });
                    }
                    if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                        let normalized_name = name.trim().to_string();
                        if normalized_name.is_empty() {
                            return None;
                        }
                        let commit_sha = item
                            .get("commit")
                            .and_then(|commit| commit.get("sha"))
                            .and_then(|sha| sha.as_str())
                            .and_then(Self::normalize_git_commit_sha);
                        return Some(LatestLerobotTagInfo {
                            name: normalized_name,
                            commit_sha,
                        });
                    }
                    item.get("tag").and_then(|v| v.as_str()).and_then(|tag| {
                        let normalized_name = tag.trim().to_string();
                        if normalized_name.is_empty() {
                            None
                        } else {
                            Some(LatestLerobotTagInfo {
                                name: normalized_name,
                                commit_sha: None,
                            })
                        }
                    })
                })
                .collect(),
            serde_json::Value::Object(_) => value
                .get("tags")
                .map(Self::extract_tag_infos_from_value)
                .unwrap_or_default(),
            _ => Vec::new(),
        }
    }

    fn select_latest_vulcan_tag(tags: Vec<LatestLerobotTagInfo>) -> Option<LatestLerobotTagInfo> {
        let mut best_semver: Option<(SimpleSemver, LatestLerobotTagInfo)> = None;

        for tag in tags {
            let trimmed = tag.name.trim();
            if !trimmed.starts_with("vulcan/") {
                continue;
            }
            let normalized = trimmed.to_string();
            if let Some(version) = Self::parse_vulcan_semver(&normalized) {
                match best_semver.as_ref() {
                    Some((best_version, _)) if &version <= best_version => {}
                    _ => {
                        best_semver = Some((
                            version,
                            LatestLerobotTagInfo {
                                name: normalized.clone(),
                                commit_sha: tag.commit_sha.clone(),
                            },
                        ));
                    }
                }
            }
        }

        best_semver.map(|(_, tag)| tag)
    }

    fn parse_vulcan_semver(tag: &str) -> Option<SimpleSemver> {
        let normalized = Self::normalize_vulcan_tag(tag)?;
        let raw_version = normalized.strip_prefix("vulcan/")?;
        let version = raw_version.strip_prefix('v').unwrap_or(raw_version);
        Self::parse_semver_core(version)
    }

    fn parse_semver_core(value: &str) -> Option<SimpleSemver> {
        let mut segments = value.split('.');
        let major = segments.next()?.parse::<u64>().ok()?;
        let minor = segments.next()?.parse::<u64>().ok()?;
        let patch = segments.next()?.parse::<u64>().ok()?;
        if segments.next().is_some() {
            return None;
        }
        Some(SimpleSemver {
            major,
            minor,
            patch,
        })
    }

    fn normalize_vulcan_tag(tag: &str) -> Option<String> {
        let trimmed = tag.trim();
        if trimmed.is_empty() {
            return None;
        }
        if !trimmed.starts_with("vulcan/") {
            return None;
        }
        Some(trimmed.to_string())
    }

    fn compare_vulcan_release_tags(current_tag: &str, latest_tag: &str) -> Option<Ordering> {
        let current_version = Self::parse_vulcan_semver(current_tag)?;
        let latest_version = Self::parse_vulcan_semver(latest_tag)?;
        Some(current_version.cmp(&latest_version))
    }

    fn resolve_lerobot_release_state(
        current_release: &CurrentLerobotReleaseInfo,
        latest_release: Option<&LatestLerobotTagInfo>,
        manifest_release: Option<&ManifestLerobotReleaseInfo>,
        runtime_usable: bool,
    ) -> (LerobotReleaseState, Option<String>) {
        // A release marker describes source provenance, not whether setup still
        // works. Check capabilities even when the tag matches (or we're offline).
        if !runtime_usable {
            return (
                LerobotReleaseState::UpdateAvailable,
                Some("The robot runtime is incomplete or cannot launch teleoperator calibration. Update the runtime to finish setup.".to_string()),
            );
        }
        if current_release.source == CurrentLerobotReleaseSource::GitUntagged {
            return (
                LerobotReleaseState::CustomBuild,
                Some("This runtime is on an untagged local checkout.".to_string()),
            );
        }

        let manifest_tag = manifest_release.and_then(|release| release.tag.as_deref());
        if manifest_tag.is_none() {
            return (
                LerobotReleaseState::Unknown,
                Some("Release metadata is incomplete because latest.json is missing modules.lerobot-vulcan.tag.".to_string()),
            );
        }

        let latest_release = match latest_release {
            Some(release) => release,
            None => {
                return (
                    LerobotReleaseState::Unknown,
                    Some(
                        "Unable to resolve the latest released lerobot-vulcan runtime tag."
                            .to_string(),
                    ),
                );
            }
        };

        let current_tag = match current_release.tag.as_deref() {
            Some(tag) => tag,
            None => {
                return (
                    LerobotReleaseState::Unknown,
                    Some("Installed lerobot-vulcan runtime release metadata could not be determined.".to_string()),
                );
            }
        };

        match Self::compare_vulcan_release_tags(current_tag, &latest_release.name) {
            Some(Ordering::Less) => (
                LerobotReleaseState::UpdateAvailable,
                Some(format!(
                    "A newer lerobot-vulcan runtime release tag is available: {}.",
                    latest_release.name
                )),
            ),
            Some(Ordering::Equal)
                if current_release.commit.as_ref().zip(latest_release.commit_sha.as_ref())
                    .is_some_and(|(current, latest)| current != latest) => (
                LerobotReleaseState::UpdateAvailable,
                Some("The installed runtime does not match the released source. Update the runtime to refresh it.".to_string()),
            ),
            Some(Ordering::Equal | Ordering::Greater) => (
                LerobotReleaseState::UpToDate,
                Some("Your lerobot-vulcan runtime is on the latest released tag.".to_string()),
            ),
            None => (
                LerobotReleaseState::Unknown,
                Some("lerobot-vulcan runtime release tags could not be compared.".to_string()),
            ),
        }
    }

    fn lerobot_tag_from_zip_url(zip_url: &str) -> Option<String> {
        let filename = zip_url.split(['?', '#']).next()?.rsplit('/').next()?;
        let version = filename
            .strip_prefix("lerobot-vulcan_vulcan-")?
            .strip_suffix(".zip")?;
        let tag = format!("vulcan/{}", version);
        Self::normalize_vulcan_tag(&tag)
            .filter(|normalized| Self::parse_vulcan_semver(normalized).is_some())
    }

    fn persist_current_lerobot_marker(
        setup_dir: &Path,
        app_handle: &AppHandle,
        downloaded_zip_url: Option<&str>,
    ) {
        let marker = Self::marker_for_installed_source(
            downloaded_zip_url,
            Self::read_current_lerobot_git_tag(app_handle),
            Self::read_current_lerobot_git_commit(app_handle),
            Self::read_current_lerobot_marker(app_handle),
        );
        if let Some(marker) = marker {
            let _ =
                Self::write_current_lerobot_commit_with_tag(setup_dir, &marker.commit, marker.tag);
        }
    }

    fn marker_for_installed_source(
        downloaded_zip_url: Option<&str>,
        git_tag: Option<String>,
        git_commit: Option<String>,
        existing: Option<LerobotCommitMarker>,
    ) -> Option<LerobotCommitMarker> {
        // Remote release metadata is not evidence of what is installed. A fresh
        // archive supersedes old markers; a dependency repair preserves provenance.
        if let Some(url) = downloaded_zip_url {
            let tag = Self::lerobot_tag_from_zip_url(url)?;
            return Some(LerobotCommitMarker {
                commit: tag.clone(),
                tag: Some(tag),
            });
        }
        if let Some(commit) = git_commit {
            return Some(LerobotCommitMarker {
                commit,
                tag: git_tag,
            });
        }
        existing
    }

    fn write_current_lerobot_commit_with_tag(
        setup_dir: &Path,
        commit: &str,
        tag: Option<String>,
    ) -> Result<(), String> {
        let marker = LerobotCommitMarker {
            commit: commit.to_string(),
            tag,
        };
        let json = serde_json::to_string_pretty(&marker)
            .map_err(|e| format!("Failed to serialize commit marker: {}", e))?;
        let marker_path = setup_dir.join("lerobot_vulcan_commit.json");
        fs::write(marker_path, json)
            .map_err(|e| format!("Failed to write commit marker: {}", e))?;
        Ok(())
    }

    fn resolve_current_lerobot_release_info(app_handle: &AppHandle) -> CurrentLerobotReleaseInfo {
        let git_commit = Self::read_current_lerobot_git_commit(app_handle);
        let git_tag = Self::read_current_lerobot_git_tag(app_handle);

        if let Some(commit) = git_commit {
            return CurrentLerobotReleaseInfo {
                source: if git_tag.is_some() {
                    CurrentLerobotReleaseSource::GitTagged
                } else {
                    CurrentLerobotReleaseSource::GitUntagged
                },
                tag: git_tag,
                commit: Some(commit),
            };
        }

        let marker_tag = Self::read_current_lerobot_tag_marker(app_handle);
        let marker_commit = Self::read_current_lerobot_commit_marker(app_handle);
        if marker_tag.is_some() || marker_commit.is_some() {
            return CurrentLerobotReleaseInfo {
                source: CurrentLerobotReleaseSource::Marker,
                tag: marker_tag,
                commit: marker_commit,
            };
        }

        CurrentLerobotReleaseInfo {
            source: CurrentLerobotReleaseSource::Missing,
            tag: None,
            commit: None,
        }
    }

    fn read_current_lerobot_marker(app_handle: &AppHandle) -> Option<LerobotCommitMarker> {
        let app_data_dir = app_handle.path().app_data_dir().ok()?;
        let marker_path = app_data_dir
            .join("setup")
            .join("lerobot_vulcan_commit.json");
        let contents = fs::read_to_string(marker_path).ok()?;
        serde_json::from_str(&contents).ok()
    }

    fn read_current_lerobot_commit_marker(app_handle: &AppHandle) -> Option<String> {
        let marker = Self::read_current_lerobot_marker(app_handle)?;
        Self::normalize_git_commit_sha(&marker.commit)
    }

    fn read_current_lerobot_tag_marker(app_handle: &AppHandle) -> Option<String> {
        let marker = Self::read_current_lerobot_marker(app_handle)?;
        marker
            .tag
            .or_else(|| Self::normalize_vulcan_tag(&marker.commit))
    }

    fn read_current_lerobot_git_tag(app_handle: &AppHandle) -> Option<String> {
        let lerobot_dir = Self::resolve_lerobot_dir(app_handle)?;
        if !lerobot_dir.exists() {
            return None;
        }

        let mut command = Command::new("git");
        command
            .args(["tag", "--points-at", "HEAD"])
            .current_dir(&lerobot_dir);
        configure_std_command(&mut command);
        let output = command.output().ok()?;
        if !output.status.success() {
            return None;
        }

        let tags = String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(|line| line.trim().to_string())
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>();
        Self::select_latest_vulcan_tag(
            tags.into_iter()
                .map(|name| LatestLerobotTagInfo {
                    name,
                    commit_sha: None,
                })
                .collect(),
        )
        .map(|tag| tag.name)
    }

    fn resolve_lerobot_dir(app_handle: &AppHandle) -> Option<PathBuf> {
        if BuildService::is_dev_mode() {
            DirectoryService::get_current_dir_dev()
                .ok()
                .map(|path| path.join("modules").join("lerobot-vulcan"))
        } else {
            let app_data_dir = app_handle.path().app_data_dir().ok()?;
            Some(app_data_dir.join("modules").join("lerobot-vulcan"))
        }
    }

    fn read_current_lerobot_git_commit(app_handle: &AppHandle) -> Option<String> {
        let lerobot_dir = Self::resolve_lerobot_dir(app_handle)?;
        if !lerobot_dir.exists() {
            return None;
        }

        let mut command = Command::new("git");
        command
            .args(["rev-parse", "HEAD"])
            .current_dir(&lerobot_dir);
        configure_std_command(&mut command);
        let output = command.output().ok()?;
        if !output.status.success() {
            return None;
        }

        let commit = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if commit.is_empty() {
            None
        } else {
            Self::normalize_git_commit_sha(&commit)
        }
    }

    fn normalize_git_commit_sha(value: &str) -> Option<String> {
        let trimmed = value.trim();
        if trimmed.len() < 7 || trimmed.len() > 40 {
            return None;
        }
        if !trimmed.chars().all(|char| char.is_ascii_hexdigit()) {
            return None;
        }
        Some(trimmed.to_ascii_lowercase())
    }

    fn reinstall_dependencies(
        app_handle: &AppHandle,
        emit: Option<&dyn Fn(SetupProgress)>,
    ) -> Result<(), String> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data directory: {}", e))?;

        let setup_dir = app_data_dir.join("setup");
        let marker_path = setup_dir.join("lerobot_vulcan_installed");
        let lerobot_dir = if BuildService::is_dev_mode() {
            DirectoryService::get_current_dir_dev()?
                .join("modules")
                .join("lerobot-vulcan")
        } else {
            app_data_dir.join("modules").join("lerobot-vulcan")
        };

        if !lerobot_dir.exists() {
            return Self::ensure_installed(app_handle, emit, false, None);
        }

        fs::create_dir_all(&setup_dir)
            .map_err(|e| format!("Failed to create setup directory: {}", e))?;

        Self::emit_step(
            emit,
            "download",
            "success",
            Some("lerobot-vulcan already present".to_string()),
        );
        Self::emit_step(
            emit,
            "extract",
            "success",
            Some("lerobot-vulcan already extracted".to_string()),
        );

        Self::emit_step(
            emit,
            "uv",
            "started",
            Some("Preparing uv runtime".to_string()),
        );
        let uv_target = Self::ensure_uv_binary(app_handle, &app_data_dir)?;
        Self::emit_step(emit, "uv", "success", None);

        let python_path = Self::ensure_virtual_env_ready(
            &uv_target,
            &lerobot_dir,
            emit,
            "Using existing virtual environment",
            "Repairing virtual environment",
        )?;

        Self::emit_step(
            emit,
            "deps",
            "started",
            Some("Refreshing Sourccey desktop runtime".to_string()),
        );
        Self::install_lerobot_extra(
            &uv_target,
            &lerobot_dir,
            &python_path,
            Self::SOURCCEY_DESKTOP_RUNTIME_EXTRA,
        )
        .map_err(|e| {
            Self::emit_step(emit, "deps", "error", Some(e.clone()));
            e
        })?;
        Self::emit_step(emit, "deps", "success", None);

        Self::run_sourccey_post_install(&python_path, &lerobot_dir, "desktop").map_err(|e| {
            Self::emit_step(emit, "post-install", "error", Some(e.clone()));
            e
        })?;
        Self::emit_step(emit, "post-install", "success", None);

        Self::emit_step(
            emit,
            "protobuf",
            "success",
            Some("Using protobuf bindings bundled with lerobot-robot-sourccey".to_string()),
        );

        fs::write(&marker_path, "ok")
            .map_err(|e| format!("Failed to write setup marker: {}", e))?;

        Self::persist_current_lerobot_marker(&setup_dir, app_handle, None);

        DirectoryService::set_project_root_override(app_data_dir);

        Self::emit_step(
            emit,
            "complete",
            "success",
            Some("Setup complete".to_string()),
        );

        Ok(())
    }

    fn run_command(
        exe: &Path,
        args: &[&str],
        working_dir: &Path,
        label: &str,
    ) -> Result<(), String> {
        if !exe.exists() {
            return Err(format!("{} executable not found at: {:?}", label, exe));
        }

        let mut command = Command::new(exe);
        command.args(args).current_dir(working_dir);
        Self::configure_setup_command_env(&mut command);
        configure_std_command(&mut command);
        Self::run_streaming_setup_command(&mut command, label)
    }

    fn run_git_command(args: &[&str], working_dir: &Path, label: &str) -> Result<(), String> {
        let mut command = Command::new("git");
        command.args(args).current_dir(working_dir);
        // Keep Git for Windows' usr/bin on PATH. Git LFS installs hooks with a
        // `#!/bin/sh` shebang, and filtering that directory makes Git unable to
        // spawn otherwise-valid post-checkout/post-merge hooks.
        configure_std_command(&mut command);
        Self::run_streaming_setup_command(&mut command, label)
    }

    fn run_streaming_setup_command(command: &mut Command, label: &str) -> Result<(), String> {
        Self::record_desktop_log(format!("$ {}", label));
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Failed to run {}: {}", label, error))?;

        let recent_output = Arc::new(Mutex::new(Vec::<String>::new()));
        let mut readers = Vec::new();
        if let Some(stdout) = child.stdout.take() {
            readers.push(Self::stream_setup_pipe(stdout, Arc::clone(&recent_output)));
        }
        if let Some(stderr) = child.stderr.take() {
            readers.push(Self::stream_setup_pipe(stderr, Arc::clone(&recent_output)));
        }

        let status = child
            .wait()
            .map_err(|error| format!("Failed while waiting for {}: {}", label, error))?;
        for reader in readers {
            let _ = reader.join();
        }
        if !status.success() {
            let details = recent_output
                .lock()
                .ok()
                .map(|lines| lines.join("\n"))
                .unwrap_or_default();
            return Err(if details.is_empty() {
                format!("{} failed with status: {}", label, status)
            } else {
                format!("{} failed: {}", label, details)
            });
        }
        Self::record_desktop_log(format!("{} completed", label));
        Ok(())
    }

    fn stream_setup_pipe<R>(
        pipe: R,
        recent_output: Arc<Mutex<Vec<String>>>,
    ) -> std::thread::JoinHandle<()>
    where
        R: Read + Send + 'static,
    {
        std::thread::spawn(move || {
            for line in BufReader::new(pipe).lines().map_while(Result::ok) {
                let trimmed = line.trim_end().to_string();
                if trimmed.is_empty() {
                    continue;
                }
                Self::record_desktop_log(trimmed.clone());
                if let Ok(mut lines) = recent_output.lock() {
                    lines.push(trimmed);
                    if lines.len() > 20 {
                        lines.remove(0);
                    }
                }
            }
        })
    }

    fn run_sourccey_post_install(
        python_path: &Path,
        working_dir: &Path,
        profile: &str,
    ) -> Result<(), String> {
        let scripts_dir = python_path.parent().ok_or_else(|| {
            format!(
                "Python executable has no scripts directory: {:?}",
                python_path
            )
        })?;
        #[cfg(windows)]
        let setup_executable = scripts_dir.join("sourccey-setup.exe");
        #[cfg(not(windows))]
        let setup_executable = scripts_dir.join("sourccey-setup");
        Self::run_command(
            &setup_executable,
            &[profile],
            working_dir,
            &format!("sourccey-setup {}", profile),
        )?;
        if profile == "desktop" && !Self::teleop_calibration_is_usable(python_path) {
            return Err("The installed runtime cannot launch sourccey-teleop-calibrate. Update the runtime to a release providing the desktop calibration command.".to_string());
        }
        Ok(())
    }

    fn git_head_contains_commit(repo_dir: &Path, commit: &str) -> bool {
        let mut command = Command::new("git");
        command
            .args(["merge-base", "--is-ancestor", commit, "HEAD"])
            .current_dir(repo_dir);
        configure_std_command(&mut command);
        command
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    fn run_uv_pip_install(
        uv_target: &Path,
        working_dir: &Path,
        python_path: &Path,
        extras: Option<&str>,
        no_cache: bool,
        label: &str,
    ) -> Result<(), String> {
        let args = Self::uv_pip_install_args(python_path, extras, no_cache);
        let arg_refs: Vec<&str> = args.iter().map(|arg| arg.as_str()).collect();
        Self::run_command(uv_target, &arg_refs, working_dir, label)
    }

    fn install_lerobot_extra(
        uv_target: &Path,
        working_dir: &Path,
        python_path: &Path,
        extra: &str,
    ) -> Result<(), String> {
        let label = format!("uv pip install {}", extra);
        let first_result = Self::run_uv_pip_install(
            uv_target,
            working_dir,
            python_path,
            Some(extra),
            false,
            label.as_str(),
        );
        let result = match first_result {
            Err(error) if Self::is_uv_git_checkout_collision(&error) => Self::run_uv_pip_install(
                uv_target,
                working_dir,
                python_path,
                Some(extra),
                true,
                &format!("{} (clean-cache retry)", label),
            ),
            result => result,
        };
        result.map_err(|error| {
            format!(
                "Failed to install lerobot-vulcan package `{}': {}",
                extra, error
            )
        })
    }

    fn is_uv_git_checkout_collision(error: &str) -> bool {
        let normalized = error.to_ascii_lowercase();
        normalized.contains("git operation failed")
            && normalized.contains("destination path")
            && normalized.contains("already exists and is not an empty directory")
    }

    fn uv_pip_install_args(
        python_path: &Path,
        extras: Option<&str>,
        no_cache: bool,
    ) -> Vec<String> {
        let mut args = vec!["pip".to_string(), "install".to_string()];
        if no_cache {
            args.push("--no-cache".to_string());
        }
        args.push("--python".to_string());
        args.push(python_path.to_string_lossy().to_string());

        #[cfg(windows)]
        {
            // NumPy has a Windows wheel for our Python 3.12 venv; forcing binary avoids
            // falling back to a local MSVC build when toolchains are partially configured.
            args.push("--only-binary".to_string());
            args.push("numpy".to_string());
        }

        args.push("-e".to_string());
        args.push(match extras {
            Some(extras) => format!(".[{}]", extras),
            None => ".".to_string(),
        });

        args
    }

    fn uv_transformers_repair_args(python_path: &Path) -> Vec<String> {
        vec![
            "pip".to_string(),
            "install".to_string(),
            "--python".to_string(),
            python_path.to_string_lossy().to_string(),
            "--reinstall-package".to_string(),
            "transformers".to_string(),
            Self::XVLA_TRANSFORMERS_REQUIREMENT.to_string(),
        ]
    }

    fn repair_transformers_dependency(
        uv_target: &Path,
        working_dir: &Path,
        python_path: &Path,
    ) -> Result<(), String> {
        let args = Self::uv_transformers_repair_args(python_path);
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        Self::run_command(
            uv_target,
            &arg_refs,
            working_dir,
            "uv pip reinstall XVLA transformers dependency",
        )
    }

    fn uv_venv_args() -> [&'static str; 4] {
        ["venv", "--clear", "--python", Self::UV_VENV_PYTHON_VERSION]
    }

    fn ensure_virtual_env_ready(
        uv_target: &Path,
        lerobot_dir: &Path,
        emit: Option<&dyn Fn(SetupProgress)>,
        ready_message: &str,
        repair_message: &str,
    ) -> Result<PathBuf, String> {
        let python_path = Self::python_path_for(lerobot_dir);
        if Self::python_path_is_usable(&python_path) {
            Self::emit_step(emit, "venv", "success", Some(ready_message.to_string()));
            return Ok(python_path);
        }

        Self::emit_step(emit, "venv", "started", Some(repair_message.to_string()));
        Self::remove_virtual_env_dir(lerobot_dir)?;
        let venv_args = Self::uv_venv_args();
        Self::run_command(uv_target, &venv_args, lerobot_dir, "uv venv")?;

        if !Self::python_path_is_usable(&python_path) {
            return Err(format!(
                "Created virtual environment is not usable at {}",
                python_path.display()
            ));
        }

        Self::emit_step(emit, "venv", "success", None);
        Ok(python_path)
    }

    fn python_can_import(python_path: &Path, module: &str) -> bool {
        Self::python_import_error(python_path, module).is_none()
    }

    fn python_import_error(python_path: &Path, module: &str) -> Option<String> {
        if !Self::python_path_is_usable(python_path) {
            return Some(format!(
                "Python executable is not usable: {}",
                python_path.display()
            ));
        }
        let code = format!("import {}", module);
        let mut command = Command::new(python_path);
        command.args(["-c", code.as_str()]);
        Self::configure_setup_command_env(&mut command);
        configure_std_command(&mut command);
        match command.output() {
            Ok(output) if output.status.success() => None,
            Ok(output) => {
                let stdout = String::from_utf8_lossy(&output.stdout);
                let stderr = String::from_utf8_lossy(&output.stderr);
                let mut details = format!(
                    "Python import `{}` failed using {} with status {}.",
                    module,
                    python_path.display(),
                    output.status
                );
                if !stdout.trim().is_empty() {
                    details.push_str(&format!("\nstdout: {}", stdout.trim()));
                }
                if !stderr.trim().is_empty() {
                    details.push_str(&format!("\nstderr: {}", stderr.trim()));
                }
                Some(details)
            }
            Err(error) => Some(format!(
                "Failed to run Python import `{}` using {}: {}",
                module,
                python_path.display(),
                error
            )),
        }
    }

    fn teleop_calibration_is_usable(python_path: &Path) -> bool {
        let Some(scripts_dir) = python_path.parent() else {
            return false;
        };
        let executable = scripts_dir.join(if cfg!(windows) {
            "sourccey-teleop-calibrate.exe"
        } else {
            "sourccey-teleop-calibrate"
        });
        let mut command = Command::new(executable);
        command
            .arg("--help")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        Self::configure_setup_command_env(&mut command);
        configure_std_command(&mut command);
        command
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    fn python_path_is_usable(python_path: &Path) -> bool {
        if !python_path.exists() {
            return false;
        }

        let mut command = Command::new(python_path);
        command.arg("--version");
        Self::configure_setup_command_env(&mut command);
        configure_std_command(&mut command);
        command
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    fn remove_virtual_env_dir(lerobot_dir: &Path) -> Result<(), String> {
        let virtual_env_dir = Self::virtual_env_dir_for(lerobot_dir);
        if virtual_env_dir.exists() {
            fs::remove_dir_all(&virtual_env_dir).map_err(|e| {
                format!(
                    "Failed to remove virtual environment at {}: {}",
                    virtual_env_dir.display(),
                    e
                )
            })?;
        }
        Ok(())
    }

    fn configure_setup_command_env(cmd: &mut Command) {
        cmd.env("PYTHONIOENCODING", "utf-8");
        cmd.env("PYTHONUTF8", "1");

        // AppImage launchers point these variables at the temporary mounted
        // image. External Python and uv subprocesses must use their own
        // interpreter layout instead of the AppImage's incomplete Python tree.
        #[cfg(target_os = "linux")]
        {
            cmd.env_remove("PYTHONHOME");
            cmd.env_remove("PYTHONPATH");
        }

        #[cfg(windows)]
        if let Some(path) = Self::sanitized_windows_setup_path() {
            cmd.env("PATH", path);
        }
    }

    #[cfg(windows)]
    fn sanitized_windows_setup_path() -> Option<OsString> {
        let path_var = std::env::var_os("PATH")?;
        let filtered: Vec<PathBuf> = std::env::split_paths(&path_var)
            .filter(|path| !Self::is_git_usr_bin_path(path))
            .collect();

        std::env::join_paths(filtered).ok()
    }

    #[cfg(windows)]
    fn is_git_usr_bin_path(path: &Path) -> bool {
        let normalized = path
            .to_string_lossy()
            .replace('/', "\\")
            .to_ascii_lowercase();
        normalized.ends_with("\\git\\usr\\bin")
    }

    fn download_file(url: &str, dest: &Path) -> Result<(), String> {
        let response = reqwest::blocking::get(url)
            .map_err(|e| format!("Failed to download {}: {}", url, e))?;

        if !response.status().is_success() {
            return Err(format!("Download failed ({}): {}", response.status(), url));
        }

        let mut file =
            fs::File::create(dest).map_err(|e| format!("Failed to create {:?}: {}", dest, e))?;
        let mut content = io::BufReader::new(response);
        io::copy(&mut content, &mut file)
            .map_err(|e| format!("Failed to write download to {:?}: {}", dest, e))?;
        Ok(())
    }

    fn resolve_lerobot_zip_sha256(zip_url: &str) -> Result<String, String> {
        if let Ok(sha_from_env) = std::env::var("SOURCCEY_LEROBOT_ZIP_SHA256") {
            let trimmed = sha_from_env.trim();
            if !trimmed.is_empty() {
                return Self::normalize_sha256(trimmed);
            }
        }

        let sha_url = std::env::var("SOURCCEY_LEROBOT_ZIP_SHA256_URL")
            .unwrap_or_else(|_| format!("{}.sha256", zip_url));

        let response = reqwest::blocking::get(&sha_url)
            .map_err(|e| format!("Failed to download zip checksum {}: {}", sha_url, e))?;
        if !response.status().is_success() {
            return Err(format!(
                "Checksum download failed ({}): {}. Set SOURCCEY_LEROBOT_ZIP_SHA256 or provide a valid SOURCCEY_LEROBOT_ZIP_SHA256_URL.",
                response.status(),
                sha_url
            ));
        }

        let body = response
            .text()
            .map_err(|e| format!("Failed to read checksum payload {}: {}", sha_url, e))?;
        let checksum = body
            .split_whitespace()
            .next()
            .ok_or_else(|| format!("Checksum payload is empty: {}", sha_url))?;
        Self::normalize_sha256(checksum)
    }

    fn normalize_sha256(value: &str) -> Result<String, String> {
        let normalized = value.trim().to_ascii_lowercase();
        if normalized.len() != 64 || !normalized.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(format!("Invalid SHA-256 checksum format: {}", value));
        }
        Ok(normalized)
    }

    fn verify_file_sha256(file_path: &Path, expected_sha256: &str) -> Result<(), String> {
        let normalized_expected = Self::normalize_sha256(expected_sha256)?;
        let file = fs::File::open(file_path).map_err(|e| {
            format!(
                "Failed to open {:?} for checksum verification: {}",
                file_path, e
            )
        })?;
        let mut reader = io::BufReader::new(file);
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 8192];
        loop {
            let bytes_read = reader.read(&mut buf).map_err(|e| {
                format!(
                    "Failed to read {:?} during checksum verification: {}",
                    file_path, e
                )
            })?;
            if bytes_read == 0 {
                break;
            }
            hasher.update(&buf[..bytes_read]);
        }
        let actual_sha256 = format!("{:x}", hasher.finalize());
        if actual_sha256 != normalized_expected {
            return Err(format!(
                "Checksum verification failed for {:?}: expected {}, got {}",
                file_path, normalized_expected, actual_sha256
            ));
        }
        Ok(())
    }

    fn extract_zip(zip_path: &Path, target_dir: &Path) -> Result<(), String> {
        let file = fs::File::open(zip_path)
            .map_err(|e| format!("Failed to open {:?}: {}", zip_path, e))?;
        let mut archive =
            zip::ZipArchive::new(file).map_err(|e| format!("Failed to read zip: {}", e))?;

        for i in 0..archive.len() {
            let mut entry = archive
                .by_index(i)
                .map_err(|e| format!("Zip entry error: {}", e))?;
            let entry_path = match entry.enclosed_name() {
                Some(name) => name.to_owned(),
                None => continue,
            };
            let out_path = target_dir.join(entry_path);

            if entry.is_dir() {
                fs::create_dir_all(&out_path)
                    .map_err(|e| format!("Failed to create directory {:?}: {}", out_path, e))?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Failed to create directory {:?}: {}", parent, e))?;
                }
                let mut outfile = fs::File::create(&out_path)
                    .map_err(|e| format!("Failed to create {:?}: {}", out_path, e))?;
                io::copy(&mut entry, &mut outfile)
                    .map_err(|e| format!("Failed to write {:?}: {}", out_path, e))?;
            }
        }

        Ok(())
    }

    fn find_uv_binary(resource_dir: &Path) -> Option<PathBuf> {
        #[cfg(windows)]
        let candidates = [
            resource_dir.join("resources").join("uv").join("uv.exe"),
            resource_dir.join("uv").join("uv.exe"),
        ];

        #[cfg(not(windows))]
        let candidates = [
            resource_dir.join("resources").join("uv").join("uv"),
            resource_dir.join("uv").join("uv"),
        ];
        candidates.into_iter().find(|path| path.exists())
    }

    fn find_linux_uv_binary(resource_dir: &Path) -> Option<PathBuf> {
        let candidates = [
            resource_dir.join("resources").join("uv").join("uv"),
            resource_dir.join("uv").join("uv"),
        ];
        candidates.into_iter().find(|path| path.exists())
    }

    fn find_binary_in_path(binary_name: &str) -> Option<PathBuf> {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(path_var) = std::env::var_os("PATH") {
            candidates.extend(std::env::split_paths(&path_var).map(|dir| dir.join(binary_name)));
        }
        if let Some(home) = std::env::var_os("HOME") {
            let home_path = PathBuf::from(home);
            candidates.push(home_path.join(".local").join("bin").join(binary_name));
            candidates.push(home_path.join(".cargo").join("bin").join(binary_name));
        }
        candidates.push(PathBuf::from("/usr/local/bin").join(binary_name));
        candidates.push(PathBuf::from("/usr/bin").join(binary_name));
        candidates
            .into_iter()
            .find(|path| path.exists() && path.is_file())
    }

    fn is_command_usable(exe: &Path, args: &[&str]) -> bool {
        if !exe.exists() {
            return false;
        }
        let mut command = Command::new(exe);
        command.args(args);
        configure_std_command(&mut command);
        command
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    #[cfg(unix)]
    fn ensure_executable(path: &Path) -> Result<(), String> {
        use std::os::unix::fs::PermissionsExt;
        let metadata = fs::metadata(path)
            .map_err(|e| format!("Failed to read uv binary permissions: {}", e))?;
        let mut perms = metadata.permissions();
        let mode = perms.mode();
        if mode & 0o111 == 0 {
            perms.set_mode(mode | 0o755);
            fs::set_permissions(path, perms)
                .map_err(|e| format!("Failed to set uv binary executable bit: {}", e))?;
        }
        Ok(())
    }

    #[cfg(not(unix))]
    fn ensure_executable(_path: &Path) -> Result<(), String> {
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn install_uv_macos(install_dir: &Path) -> Result<PathBuf, String> {
        fs::create_dir_all(install_dir)
            .map_err(|e| format!("Failed to create uv install directory: {}", e))?;
        let output = Command::new("bash")
            .arg("-lc")
            .arg("curl -LsSf https://astral.sh/uv/install.sh | sh")
            .env("UV_INSTALL_DIR", install_dir)
            .env("UV_NO_PROMPT", "1")
            .output()
            .map_err(|e| format!("Failed to run uv installer: {}", e))?;

        if !output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            let mut details = String::new();
            if !stdout.trim().is_empty() {
                details.push_str(&format!("\nstdout: {}", stdout.trim()));
            }
            if !stderr.trim().is_empty() {
                details.push_str(&format!("\nstderr: {}", stderr.trim()));
            }
            return Err(format!(
                "uv installer failed with status: {}{}",
                output.status, details
            ));
        }

        let uv_path = install_dir.join("uv");
        if !uv_path.exists() {
            if let Some(path) = Self::find_binary_in_path("uv") {
                return Ok(path);
            }
            return Err(format!(
                "uv installer did not produce an executable at {}",
                uv_path.display()
            ));
        }

        Self::ensure_executable(&uv_path)?;
        Ok(uv_path)
    }

    fn ensure_uv_binary(app_handle: &AppHandle, app_data_dir: &Path) -> Result<PathBuf, String> {
        let uv_target_dir = app_data_dir.join("bin");
        if cfg!(target_os = "linux") {
            let linux_uv_target = uv_target_dir.join("uv");
            if Self::is_command_usable(&linux_uv_target, &["--version"]) {
                return Ok(linux_uv_target);
            }
            if let Some(system_uv) = Self::find_binary_in_path("uv") {
                if Self::is_command_usable(&system_uv, &["--version"]) {
                    return Ok(system_uv);
                }
            }
            let resource_dir = app_handle
                .path()
                .resource_dir()
                .map_err(|e| format!("Failed to get resource directory: {}", e))?;
            if let Some(uv_source) = Self::find_linux_uv_binary(&resource_dir) {
                fs::create_dir_all(&uv_target_dir)
                    .map_err(|e| format!("Failed to create bin directory: {}", e))?;
                if !linux_uv_target.exists() {
                    fs::copy(&uv_source, &linux_uv_target)
                        .map_err(|e| format!("Failed to copy uv binary: {}", e))?;
                }
                Self::ensure_executable(&linux_uv_target)?;
                if Self::is_command_usable(&linux_uv_target, &["--version"]) {
                    return Ok(linux_uv_target);
                }
            }
            return Err("Linux setup requires a native `uv` binary. Install uv and retry: https://docs.astral.sh/uv/getting-started/installation/".to_string());
        }
        #[cfg(windows)]
        let existing = [uv_target_dir.join("uv.exe"), uv_target_dir.join("uv")]
            .into_iter()
            .find(|path| path.exists());

        #[cfg(not(windows))]
        let existing = [uv_target_dir.join("uv")]
            .into_iter()
            .find(|path| path.exists());
        if let Some(path) = existing {
            #[cfg(unix)]
            {
                Self::ensure_executable(&path)?;
            }
            if Self::is_command_usable(&path, &["--version"]) {
                return Ok(path);
            }
            return Err(format!(
                "Existing uv binary is not usable: {}",
                path.display()
            ));
        }

        let resource_dir = app_handle
            .path()
            .resource_dir()
            .map_err(|e| format!("Failed to get resource directory: {}", e))?;
        if let Some(uv_source) = Self::find_uv_binary(&resource_dir) {
            let uv_file_name = uv_source
                .file_name()
                .ok_or_else(|| "Bundled uv binary has no filename".to_string())?;
            let uv_target = uv_target_dir.join(uv_file_name);
            fs::create_dir_all(&uv_target_dir)
                .map_err(|e| format!("Failed to create bin directory: {}", e))?;
            if !uv_target.exists() {
                fs::copy(&uv_source, &uv_target)
                    .map_err(|e| format!("Failed to copy uv binary: {}", e))?;
            }

            #[cfg(unix)]
            {
                Self::ensure_executable(&uv_target)?;
            }

            return Ok(uv_target);
        }

        if let Some(uv_path) = Self::find_binary_in_path("uv") {
            if Self::is_command_usable(&uv_path, &["--version"]) {
                return Ok(uv_path);
            }
        }

        #[cfg(target_os = "macos")]
        {
            if let Ok(uv_path) = Self::install_uv_macos(&uv_target_dir) {
                return Ok(uv_path);
            }
        }

        Err("Bundled uv binary not found for this platform. Install uv or add it to src-tauri/resources/uv.".to_string())
    }

    fn desktop_extras_marker_path(setup_dir: &Path) -> PathBuf {
        setup_dir.join("lerobot_vulcan_desktop_extras_installed")
    }

    fn python_path_for(lerobot_dir: &Path) -> PathBuf {
        #[cfg(windows)]
        {
            Self::virtual_env_dir_for(lerobot_dir)
                .join("Scripts")
                .join("python.exe")
        }
        #[cfg(not(windows))]
        {
            Self::virtual_env_dir_for(lerobot_dir)
                .join("bin")
                .join("python")
        }
    }

    fn virtual_env_dir_for(lerobot_dir: &Path) -> PathBuf {
        lerobot_dir.join(".venv")
    }

    fn emit_step(
        emit: Option<&dyn Fn(SetupProgress)>,
        step: &str,
        status: &str,
        message: Option<String>,
    ) {
        if let Some(emit) = emit {
            emit(SetupProgress {
                step: step.to_string(),
                status: status.to_string(),
                message,
            });
        }
    }

    fn write_setup_log(app_handle: &AppHandle, message: &str) {
        if let Ok(app_data_dir) = app_handle.path().app_data_dir() {
            let log_dir = app_data_dir.join("logs");
            if fs::create_dir_all(&log_dir).is_ok() {
                let log_path = log_dir.join("setup.log");
                LogService::write_log_line(
                    log_path.to_string_lossy().as_ref(),
                    Some("setup"),
                    message,
                );
            }
        }
    }
}

#[cfg(test)]
#[path = "tests/local_setup_service_tests.rs"]
mod local_setup_service_tests;

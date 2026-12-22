// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![allow(unused_imports)]

// Import modules from the database folder
mod desktop_updates;
mod database;
use database::connection::DatabaseManager;
use serde::Serialize;
use services::setup::local_setup_service::{
    DesktopExtrasStatus, DesktopSetupProgress, LerobotUpdateStatus, LocalSetupService, SetupStatus,
};
use tauri::Manager;

// Import modules from the services folder
mod services;
use services::directory::directory_service::DirectoryService;
use services::log::log_service::LogService;

// Import modules from the utils folder
mod utils;
use utils::pagination::{PaginatedResponse, PaginationParameters};

// Import modules
mod modules;
mod packages;
mod hardware_info;
mod workspace;
use modules::log::controllers::command_log_controller::{
    add_command_log, delete_all_command_logs, delete_command_log, get_command_log,
    get_command_logs_paginated, update_command_log,
};
use modules::robot::controllers::discovery_controller::discover_lan_robots;
use modules::robot::controllers::owned_robot_controller::{
    add_owned_robot, delete_owned_robot, get_owned_robot_by_id, get_owned_robot_by_nickname,
    get_owned_robots, update_owned_robot_nickname,
};
use modules::robot::controllers::robot_controller::{
    get_all_robots, get_robot_by_id, upsert_robot_template,
};

// Import Robotics Control Modules
use modules::ai_model::controllers::ai_model_controller::{
    add_ai_model, cancel_ai_model_download, delete_ai_model, download_ai_model_from_huggingface,
    get_ai_model, get_ai_model_cache_path, get_ai_model_download_status, get_ai_models_paginated,
    sync_ai_models_from_cache, update_ai_model,
};
use modules::control::controllers::configuration::calibration_controller::{
    desktop_auto_calibrate_teleoperator, desktop_get_teleop_calibration_status,
    desktop_list_serial_ports, get_calibration_modified_at, read_calibration,
    remote_auto_calibrate, write_calibration,
};
use modules::control::controllers::configuration::configuration_controller::{
    read_config, read_remote_config, write_config, write_remote_config,
};
use modules::control::controllers::remote_control::remote_inference_controller::{
    init_remote_inference, start_remote_inference, stop_remote_inference,
};
use modules::control::controllers::remote_control::remote_record_controller::{
    begin_vr_record, get_recording_host_ip, init_remote_record, start_remote_record,
    stop_remote_record, stop_vr_capture, update_vr_record_settings,
};
use modules::control::controllers::remote_control::remote_replay_controller::{
    discover_replay_datasets, init_remote_replay, start_remote_replay, stop_remote_replay,
};
use modules::control::controllers::remote_control::remote_rollout_controller::{
    init_remote_rollout, start_remote_rollout, stop_remote_rollout,
};
use modules::control::controllers::remote_control::remote_teleop_controller::{
    init_remote_teleop, set_remote_teleop_keys, start_remote_teleop, stop_remote_teleop,
};
#[cfg(feature = "desktop")]
use modules::dataset_sync::controllers::upload_controller::{
    discover_upload_datasets, get_dataset_sync_identity, get_upload_jobs, queue_dataset_metadata,
    transmit_queued_metadata,
};
#[cfg(feature = "desktop")]
use modules::dataset_sync::services::upload_service::UploadService;
use modules::settings::controllers::desktop_auth_controller::desktop_login_via_studio;
use modules::settings::controllers::desktop_catalog_controller::desktop_get_robot_catalog;
use modules::settings::controllers::desktop_environment::desktop_environment_controller::{
    get_desktop_environment_settings, save_desktop_environment_settings,
};
use modules::settings::controllers::privacy_controller::{
    get_privacy_preferences, save_privacy_preferences,
};
use modules::settings::services::desktop_environment::desktop_environment_service::DesktopEnvironmentService;

use tauri_plugin_process::init;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopUpdateStatus {
    update_available: bool,
    current_version: Option<String>,
    target_version: Option<String>,
    release_notes: Option<String>,
    parity_passed: bool,
    force: bool,
    error: Option<String>,
}

#[derive(Debug, Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
struct SimpleVersion {
    major: u64,
    minor: u64,
    patch: u64,
}

fn extract_version_core(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }

    let normalized = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let start = normalized.find(|ch: char| ch.is_ascii_digit())?;
    let candidate = &normalized[start..];
    let end = candidate
        .find(|ch: char| !ch.is_ascii_digit() && ch != '.')
        .unwrap_or(candidate.len());
    let core = candidate[..end].trim_matches('.');
    if core.is_empty() {
        None
    } else {
        Some(core)
    }
}

fn parse_numeric_version_segments(value: &str) -> Option<Vec<u64>> {
    let core = extract_version_core(value)?;
    let segments = core
        .split('.')
        .map(str::trim)
        .map(|segment| segment.parse::<u64>().ok())
        .collect::<Option<Vec<_>>>()?;
    if segments.is_empty() {
        None
    } else {
        Some(segments)
    }
}

fn parse_simple_version(value: &str) -> Option<SimpleVersion> {
    let core = extract_version_core(value)?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }

    Some(SimpleVersion {
        major,
        minor,
        patch,
    })
}

fn is_target_newer_version(current: &str, target: &str) -> bool {
    match (parse_simple_version(current), parse_simple_version(target)) {
        (Some(current_version), Some(target_version)) => target_version > current_version,
        _ => match (
            parse_numeric_version_segments(current),
            parse_numeric_version_segments(target),
        ) {
            (Some(current_segments), Some(target_segments)) => {
                let max_len = current_segments.len().max(target_segments.len());
                for index in 0..max_len {
                    let current_part = current_segments.get(index).copied().unwrap_or(0);
                    let target_part = target_segments.get(index).copied().unwrap_or(0);
                    if target_part != current_part {
                        return target_part > current_part;
                    }
                }
                false
            }
            _ => target.trim() != current.trim(),
        },
    }
}

fn read_force_flag_from_manifest(value: &serde_json::Value, target_version: &str) -> bool {
    let manifest_version = value
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or_default();
    if manifest_version != target_version {
        return false;
    }

    value
        .get("force")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

fn resolve_updater_manifest_url() -> String {
    DesktopEnvironmentService::current_updater_manifest_url().unwrap_or_else(|_| {
        std::env::var("SOURCCEY_UPDATER_URL").unwrap_or_else(|_| {
            "https://sourccey.nyc3.digitaloceanspaces.com/updater/sourccey-desktop/latest.json".to_string()
        })
    })
}

fn read_manifest_target_version(value: &serde_json::Value) -> Option<String> {
    value
        .get("version")
        .and_then(|v| v.as_str())
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn read_manifest_release_notes(value: &serde_json::Value) -> Option<String> {
    value
        .get("notes")
        .and_then(|v| v.as_str())
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

async fn read_updater_manifest() -> Result<serde_json::Value, String> {
    let url = resolve_updater_manifest_url();
    let response = reqwest::get(&url)
        .await
        .map_err(|e| format!("Failed to fetch updater manifest from {}: {}", url, e))?;
    if !response.status().is_success() {
        return Err(format!(
            "Updater manifest request to {} returned HTTP {}",
            url,
            response.status()
        ));
    }

    response
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Failed to parse updater manifest from {}: {}", url, e))
}

#[tauri::command]
async fn desktop_update_check(app: tauri::AppHandle) -> Result<DesktopUpdateStatus, String> {
    let current_version = app.package_info().version.to_string();
    let (manifest, manifest_error) = match read_updater_manifest().await {
        Ok(value) => (Some(value), None),
        Err(error) => {
            eprintln!("{}", error);
            (None, Some(error))
        }
    };
    let manifest_target_version = manifest.as_ref().and_then(read_manifest_target_version);
    let manifest_update_available = manifest_target_version
        .as_deref()
        .map(|target| is_target_newer_version(&current_version, target))
        .unwrap_or(false);
    let manifest_force = match (manifest.as_ref(), manifest_target_version.as_deref()) {
        (Some(value), Some(target)) => read_force_flag_from_manifest(value, target),
        _ => false,
    };
    let manifest_release_notes = manifest.as_ref().and_then(read_manifest_release_notes);

    Ok(DesktopUpdateStatus {
        update_available: manifest_update_available,
        current_version: Some(current_version),
        target_version: manifest_target_version,
        release_notes: manifest_release_notes,
        parity_passed: true,
        force: manifest_force,
        error: manifest_error,
    })
}

#[tauri::command]
async fn debug_check_updates(app: tauri::AppHandle) -> Result<String, String> {
    println!("ðŸ” Debug: Starting update check...");

    // In Tauri v2, we need to use the updater plugin differently
    // The updater plugin provides a check function that we can call
    use tauri_plugin_updater::UpdaterExt;

    match app.updater() {
        Ok(updater) => {
            println!("ðŸ” Debug: Updater obtained successfully, checking for updates...");

            // Try to get more detailed error information
            match updater.check().await {
                Ok(update) => {
                    if let Some(update) = update {
                        println!("âœ… Debug: Update found: {}", update.version);
                        Ok(format!("Update found: {}", update.version))
                    } else {
                        println!("â„¹ï¸ Debug: No updates available");
                        Ok("No updates available".to_string())
                    }
                }
                Err(e) => {
                    println!("âŒ Debug: Update check failed: {}", e);
                    println!("âŒ Debug: Error details: {:?}", e);

                    // Try to provide more context about the error
                    let error_msg = format!("Update check failed: {}\n\nPossible causes:\n- Network connectivity issues\n- GitHub API rate limiting\n- SSL certificate problems\n- Corporate firewall blocking requests\n- Missing User-Agent headers", e);
                    Err(error_msg)
                }
            }
        }
        Err(e) => {
            println!("âŒ Debug: Failed to get updater: {}", e);
            Err(format!("Failed to get updater: {}", e))
        }
    }
}

fn resolve_log_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let base_dir = app
        .path()
        .app_data_dir()
        .or_else(|_| DirectoryService::get_current_dir())
        .map_err(|e| format!("Failed to resolve log directory: {}", e))?;
    let log_dir = base_dir.join("logs");
    std::fs::create_dir_all(&log_dir).map_err(|e| format!("Failed to create log dir: {}", e))?;
    Ok(log_dir)
}

fn frontend_log_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(resolve_log_dir(app)?.join("frontend.log"))
}

#[tauri::command]
fn get_log_dir(app: tauri::AppHandle) -> Result<String, String> {
    let log_dir = resolve_log_dir(&app)?;
    Ok(log_dir.to_string_lossy().to_string())
}

#[tauri::command]
fn get_lerobot_vulcan_dir() -> Result<String, String> {
    let lerobot_dir = DirectoryService::get_lerobot_vulcan_dir()?;
    Ok(lerobot_dir.to_string_lossy().to_string())
}

#[tauri::command]
fn write_frontend_log(app: tauri::AppHandle, level: String, message: String) -> Result<(), String> {
    let log_path = frontend_log_path(&app)?;
    let prefix = format!("frontend/{}", level);
    LogService::write_log_line(log_path.to_string_lossy().as_ref(), Some(&prefix), &message);
    Ok(())
}

#[tauri::command]
fn get_frontend_log_tail(
    app: tauri::AppHandle,
    max_lines: Option<usize>,
) -> Result<Vec<String>, String> {
    let log_path = frontend_log_path(&app)?;
    let limit = max_lines.unwrap_or(200).clamp(1, 1000);
    LogService::read_log_tail(log_path.to_string_lossy().as_ref(), limit)
}

#[tauri::command]
fn get_log_tail_all(
    app: tauri::AppHandle,
    max_lines: Option<usize>,
    max_lines_per_file: Option<usize>,
) -> Result<Vec<String>, String> {
    let log_dir = resolve_log_dir(&app)?;
    let limit = max_lines.unwrap_or(400).clamp(1, 2000);
    let per_file = max_lines_per_file.unwrap_or(200).clamp(1, 1000);
    LogService::read_log_tail_all(&log_dir, limit, per_file)
}

#[tauri::command]
fn clear_log_dir(app: tauri::AppHandle) -> Result<usize, String> {
    let log_dir = resolve_log_dir(&app)?;
    LogService::clear_log_dir(&log_dir)
}

#[tauri::command]
async fn setup_check(app: tauri::AppHandle) -> Result<SetupStatus, String> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || LocalSetupService::check_status(&app_handle))
        .await
        .map_err(|e| format!("Setup task failed: {}", e))?
}

#[tauri::command]
async fn setup_run(app: tauri::AppHandle, force: Option<bool>) -> Result<(), String> {
    let app_handle = app.clone();
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || LocalSetupService::run_setup(&app_handle, force))
        .await
        .map_err(|e| format!("Setup task failed: {}", e))?
}

#[tauri::command]
async fn setup_reset(app: tauri::AppHandle) -> Result<(), String> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || LocalSetupService::reset_modules(&app_handle))
        .await
        .map_err(|e| format!("Setup task failed: {}", e))?
}

#[tauri::command]
async fn setup_desktop_extras_check(app: tauri::AppHandle) -> Result<DesktopExtrasStatus, String> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        LocalSetupService::check_desktop_extras(&app_handle)
    })
    .await
    .map_err(|e| format!("Setup task failed: {}", e))?
}

#[tauri::command]
async fn setup_desktop_extras_run(app: tauri::AppHandle) -> Result<(), String> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || LocalSetupService::run_desktop_extras(&app_handle))
        .await
        .map_err(|e| format!("Setup task failed: {}", e))?
}

#[tauri::command]
async fn check_lerobot_update(app: tauri::AppHandle) -> Result<LerobotUpdateStatus, String> {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        LocalSetupService::check_lerobot_update(&app_handle)
    })
    .await
    .map_err(|e| format!("Setup task failed: {}", e))?
}

#[tauri::command]
fn desktop_setup_start(
    app: tauri::AppHandle,
    action: String,
    force: Option<bool>,
) -> Result<(), String> {
    if action != "repair" && action != "update" {
        return Err(format!("Unsupported desktop runtime action: {}", action));
    }
    LocalSetupService::begin_desktop_setup(&action)?;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = if action == "update" {
            LocalSetupService::reset_modules(&app_handle)
        } else {
            LocalSetupService::run_setup(&app_handle, force.unwrap_or(false))
        };
        LocalSetupService::finish_desktop_setup(&result);
    });
    Ok(())
}

#[tauri::command]
fn desktop_setup_progress() -> DesktopSetupProgress {
    LocalSetupService::desktop_setup_progress()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            if let Ok(app_data_dir) = app.path().app_data_dir() {
                DirectoryService::set_project_root_override(app_data_dir);
            }
            let dev_origin = app.config().build.dev_url.as_ref()
                .filter(|_| cfg!(debug_assertions))
                .map(|url| url.origin().ascii_serialization());
            let workspace = tauri::async_runtime::block_on(workspace::start(dev_origin))
                .map_err(std::io::Error::other)?;
            app.manage(workspace);
            workspace::execution::initialize(app.handle().clone());
            packages::slam::initialize(app.handle().clone());
            // Database initialization
            let app_handle = app.handle();
            tauri::async_runtime::block_on(async {
                match DatabaseManager::new(&app_handle).await {
                    Ok(db_manager) => {
                        println!("Database initialized successfully");
                        app_handle.manage(db_manager);
                    }
                    Err(e) => eprintln!("Failed to initialize database: {}", e),
                }
            });

            Ok(())
        })
        // Initialize all services
        .manage(init_remote_teleop())
        .manage(init_remote_record())
        .manage(init_remote_replay())
        .manage(init_remote_rollout())
        .manage(init_remote_inference())
        .invoke_handler(tauri::generate_handler![
            desktop_updates::desktop_updates,
            //----------------------------------------------------------//
            // Log API
            //----------------------------------------------------------//
            workspace::workspace_request,
            workspace::voice_input,
            workspace::workspace_info,
            workspace::ai::setup::agent_setup,
            packages::list_packages,
            packages::whisper::whisper_package,
            hardware_info::studio_hardware,
            packages::install_package,
            workspace::studio_slam,
            packages::slam::connect_slam_package,
            packages::slam::disconnect_slam_package,
            packages::slam::open_slam_package,
            packages::models::preview_package_model,
            packages::models::download_package_model,
            packages::models::package_download_status,
            packages::models::cancel_package_download,
            packages::models::retry_package_download,
            packages::models::remove_package_model,
            get_command_log,
            add_command_log,
            update_command_log,
            delete_command_log,
            delete_all_command_logs,
            get_command_logs_paginated,
            //----------------------------------------------------------//
            // Robot API
            //----------------------------------------------------------//
            get_robot_by_id,
            get_all_robots,
            upsert_robot_template,
            discover_lan_robots,
            //----------------------------------------------------------//
            // Owned Robot API
            //----------------------------------------------------------//
            get_owned_robot_by_id,
            get_owned_robot_by_nickname,
            get_owned_robots,
            add_owned_robot,
            update_owned_robot_nickname,
            delete_owned_robot,
            //----------------------------------------------------------//
            // Control Functionality
            //----------------------------------------------------------//

            // Configuration
            read_config,
            write_config,
            // Remote Configuration
            read_remote_config,
            write_remote_config,
            // Calibration
            read_calibration,
            write_calibration,
            get_calibration_modified_at,
            remote_auto_calibrate,
            desktop_get_teleop_calibration_status,
            desktop_list_serial_ports,
            desktop_auto_calibrate_teleoperator,
            // Remote Control Functions
            start_remote_teleop,
            stop_remote_teleop,
            set_remote_teleop_keys,
            start_remote_record,
            begin_vr_record,
            update_vr_record_settings,
            stop_vr_capture,
            get_recording_host_ip,
            stop_remote_record,
            start_remote_replay,
            stop_remote_replay,
            discover_replay_datasets,
            start_remote_rollout,
            stop_remote_rollout,
            start_remote_inference,
            stop_remote_inference,
            // Desktop diagnostics and package setup
            get_log_dir,
            get_lerobot_vulcan_dir,
            write_frontend_log,
            get_frontend_log_tail,
            get_log_tail_all,
            clear_log_dir,
            setup_check,
            setup_run,
            setup_reset,
            desktop_setup_start,
            desktop_setup_progress,
            setup_desktop_extras_check,
            setup_desktop_extras_run,
            check_lerobot_update,
            desktop_update_check,
            // Desktop cloud integration
            desktop_login_via_studio,
            desktop_get_robot_catalog,
            get_desktop_environment_settings,
            save_desktop_environment_settings,
            get_privacy_preferences,
            save_privacy_preferences,
            // Store and cart functions removed

            // Debug API
            debug_check_updates,
            // AI Model API
            add_ai_model,
            get_ai_model,
            update_ai_model,
            delete_ai_model,
            get_ai_models_paginated,
            sync_ai_models_from_cache,
            download_ai_model_from_huggingface,
            get_ai_model_download_status,
            cancel_ai_model_download,
            get_ai_model_cache_path,
            // LeRobot Dataset Sync API
            #[cfg(feature = "desktop")]
            discover_upload_datasets,
            #[cfg(feature = "desktop")]
            get_upload_jobs,
            #[cfg(feature = "desktop")]
            get_dataset_sync_identity,
            #[cfg(feature = "desktop")]
            queue_dataset_metadata,
            #[cfg(feature = "desktop")]
            transmit_queued_metadata,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                tauri::async_runtime::block_on(workspace::execution::shutdown());
                let _ = tauri::async_runtime::block_on(packages::slam::managed::shutdown());
            }
        });
}

#[cfg(test)]
#[path = "tests/main_tests.rs"]
mod main_tests;

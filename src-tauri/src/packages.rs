//! Desktop package catalog. Installation is explicit and limited to registered drivers.
use crate::services::setup::local_setup_service::LocalSetupService;
use serde_json::{json, Value};

const CATALOG: &str = include_str!("../../packages/catalog.json");

fn catalog() -> Result<Value, String> {
    serde_json::from_str(CATALOG).map_err(|e| format!("Invalid package catalog: {e}"))
}

fn installable(id: &str) -> Result<(), String> {
    let catalog = catalog()?;
    let package = catalog["packages"]
        .as_array()
        .and_then(|packages| packages.iter().find(|p| p["id"] == id))
        .ok_or("Unknown package")?;
    if !package["platforms"]
        .as_array()
        .is_some_and(|platforms| platforms.iter().any(|p| p == std::env::consts::OS))
    {
        return Err("This package is not supported on this desktop platform.".into());
    }
    if package["driver"] != "lerobot" || id != "lerobot" {
        return Err("This package slot does not have an installer yet.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn list_packages(app: tauri::AppHandle) -> Result<Value, String> {
    let mut catalog = catalog()?;
    let status =
        tauri::async_runtime::spawn_blocking(move || LocalSetupService::check_status(&app))
            .await
            .map_err(|e| e.to_string())?;
    for package in catalog["packages"]
        .as_array_mut()
        .ok_or("Invalid package list")?
    {
        package["status"] = json!(if package["driver"].is_null() {
            "planned"
        } else if status.as_ref().is_ok_and(|s| s.installed) {
            "installed"
        } else {
            "available"
        });
        if package["id"] == "lerobot" {
            if let Err(error) = &status {
                package["error"] = json!(error);
            }
        }
    }
    Ok(catalog)
}

#[tauri::command]
pub fn install_package(app: tauri::AppHandle, id: String) -> Result<(), String> {
    installable(&id)?;
    // The existing runtime's process-wide guard prevents overlapping installs.
    LocalSetupService::begin_desktop_setup("repair")?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = LocalSetupService::run_setup(&app, false);
        LocalSetupService::finish_desktop_setup(&result);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_unknown_and_unimplemented_installers() {
        assert!(installable("lerobot").is_ok());
        for id in ["harness", "slam", "../lerobot", "arbitrary-command"] {
            assert!(installable(id).is_err());
        }
    }
}

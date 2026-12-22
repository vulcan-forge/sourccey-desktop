//! Trusted, app-bundled package catalog. Drivers own installation; manifests never contain commands.
pub mod models;
pub mod slam;
pub mod whisper;
use crate::services::setup::local_setup_service::LocalSetupService;
use serde_json::{json, Value};
use tauri::Manager;
const CATALOG: &str = include_str!("../../packages/catalog.json");
fn catalog() -> Result<Value, String> {
    let value: Value =
        serde_json::from_str(CATALOG).map_err(|e| format!("Invalid package catalog: {e}"))?;
    if value["schemaVersion"] != 2 {
        return Err("Unsupported package catalog version.".into());
    }
    Ok(value)
}
fn compatible(required: &str, current: &str) -> bool {
    fn version(value: &str) -> Option<Vec<u64>> {
        let values: Vec<u64> = value
            .split('-')
            .next()?
            .split('.')
            .map(str::parse)
            .collect::<Result<_, _>>()
            .ok()?;
        (values.len() == 3).then_some(values)
    }
    version(required)
        .zip(version(current))
        .is_some_and(|(required, current)| current >= required)
}
fn driver(id: &str) -> Result<(), String> {
    let catalog = catalog()?;
    let package = catalog["packages"]
        .as_array()
        .and_then(|p| p.iter().find(|p| p["id"] == id))
        .ok_or("Unknown package")?;
    if !package["requiresApp"]
        .as_str()
        .is_some_and(|v| compatible(v, env!("CARGO_PKG_VERSION")))
    {
        return Err("Update Sourccey Desktop before installing this package.".into());
    }
    if !package["platforms"]
        .as_array()
        .is_some_and(|p| p.iter().any(|p| p == std::env::consts::OS))
    {
        return Err("This package is not supported on this desktop platform.".into());
    }
    match (id, package["driver"].as_str()) {
        ("lerobot", Some("lerobot")) => Ok(()),
        _ => Err("This package slot does not have an installer yet.".into()),
    }
}
pub fn model_root(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|p| p.join("packages"))
        .map_err(|e| e.to_string())
}
pub fn installed_models(app: &tauri::AppHandle) -> Result<Vec<Value>, String> {
    models::installed(&model_root(app)?)
}
pub async fn resolve_model(app: &tauri::AppHandle, input: String) -> Result<String, String> {
    let root = model_root(app)?;
    tauri::async_runtime::spawn_blocking(move || {
        models::resolve_managed(&root, &input).map(|p| p.unwrap_or(input))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_packages(app: tauri::AppHandle) -> Result<Value, String> {
    let slam = slam::status().await;
    tauri::async_runtime::spawn_blocking(move || {
        let mut catalog = catalog()?;
        let status = LocalSetupService::check_status(&app);
        let identity = LocalSetupService::package_identity(&app);
        let extras = LocalSetupService::check_desktop_extras(&app);
        let models = installed_models(&app)?;
        for package in catalog["packages"]
            .as_array_mut()
            .ok_or("Invalid package list")?
        {
            if package["id"] == whisper::ID {
                package["status"]=json!(if !whisper::SUPPORTED { "planned" } else if whisper::installed(&model_root(&app)?.join(whisper::ID)) { "installed" } else { "available" });
                continue;
            }
            if package["id"] == "slam" {
                package["status"] = slam["status"].clone();
                package["connection"] = slam.clone();
                package["managed"] = slam::managed::describe(&model_root(&app)?);
                continue;
            }
            let implemented = driver(package["id"].as_str().unwrap_or("")).is_ok();
            package["status"] = json!(if !implemented {
                "planned"
            } else if status.as_ref().is_ok_and(|s| s.installed) {
                "installed"
            } else {
                "available"
            });
            package["models"] = json!(models
                .iter()
                .filter(|m| m["packageId"] == package["id"])
                .collect::<Vec<_>>());
            if implemented {
                package["runtime"] = identity.clone();
                package["aiEngineInstalled"] = json!(extras.as_ref().is_ok_and(|s| s.installed));
                package["canRemove"] = json!(identity["development"] != true);
                if let Ok(status) = &status {
                    package["missing"] = json!(status.missing);
                }
                if let Err(error) = &status {
                    package["error"] = json!(error);
                }
            }
        }
        Ok(catalog)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn install_package(
    app: tauri::AppHandle,
    id: String,
    action: Option<String>,
) -> Result<(), String> {
    driver(&id)?;
    let action = action.unwrap_or_else(|| "install".into());
    if !matches!(
        action.as_str(),
        "install" | "repair" | "ai-engine" | "remove"
    ) {
        return Err("Unknown package operation.".into());
    }
    if action == "ai-engine" && !LocalSetupService::check_status(&app)?.installed {
        return Err("Install the package runtime before adding its AI engine.".into());
    }
    let maintenance = crate::workspace::execution::package_maintenance()?;
    LocalSetupService::begin_desktop_setup(&format!("package:{id}:{action}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let _maintenance = maintenance;
        let result = match action.as_str() {
            "ai-engine" => LocalSetupService::run_desktop_extras(&app),
            "remove" => LocalSetupService::remove_package(&app),
            _ => LocalSetupService::run_setup(&app, action == "repair"),
        };
        LocalSetupService::finish_desktop_setup(&result);
    });
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_unknown_and_unimplemented_installers() {
        assert!(driver("lerobot").is_ok());
        for id in ["harness", "slam", "../lerobot", "arbitrary-command"] {
            assert!(driver(id).is_err());
        }
    }
    #[test]
    fn catalog_requires_compatible_app_versions() {
        assert!(compatible("0.1.4", "0.1.4"));
        assert!(compatible("0.1.4", "0.2.0"));
        assert!(!compatible("0.2.0", "0.1.4"));
        assert!(!compatible("invalid", "0.1.4"));
    }
}

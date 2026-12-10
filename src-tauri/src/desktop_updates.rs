//! Explicit desktop updates. Robot software has its own independent release feed.
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

#[derive(Default)]
struct Pending {
    update: Option<Update>,
    bytes: Option<Vec<u8>>,
}
static PENDING: Mutex<Pending> = Mutex::const_new(Pending {
    update: None,
    bytes: None,
});

#[tauri::command]
pub async fn desktop_updates(app: AppHandle, action: String) -> Result<Value, String> {
    if !matches!(action.as_str(), "check" | "download" | "install") {
        return Err("Unsupported update action".into());
    }
    let mut pending = PENDING
        .try_lock()
        .map_err(|_| "An update operation is already running.")?;
    if action == "check" {
        pending.update = None;
        pending.bytes = None;
        let mut update = app
            .updater_builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| e.to_string())?;
        if let Some(update) = update.as_mut() {
            update.timeout = Some(Duration::from_secs(1200));
        }
        let result = match update.as_ref() {
            Some(update) => {
                json!({"status":"available","currentVersion":app.package_info().version.to_string(),"version":update.version,"notes":update.body})
            }
            None => {
                json!({"status":"current","currentVersion":app.package_info().version.to_string()})
            }
        };
        pending.update = update;
        pending.bytes = None;
        return Ok(result);
    }
    let update = pending.update.clone().ok_or("Check for an update first.")?;
    if action == "download" {
        pending.bytes = None;
        let progress = app.clone();
        let mut received: u64 = 0;
        let bytes = update
            .download(
                move |chunk, total| {
                    received = received.saturating_add(chunk as u64);
                    let _ = progress.emit(
                        "desktop-update-progress",
                        json!({"received":received,"total":total}),
                    );
                },
                || {},
            )
            .await
            .map_err(|e| format!("Update download or signature verification failed: {e}"))?;
        pending.bytes = Some(bytes);
        return Ok(json!({"status":"ready","version":update.version}));
    }
    // This guard blocks new robot starts for the entire check/install interval.
    let _maintenance = crate::workspace::execution::package_maintenance()?;
    crate::workspace::ensure_update_idle(&app).await?;
    let bytes = pending
        .bytes
        .as_ref()
        .ok_or("Download and verify the update first.")?;
    update
        .install(bytes)
        .map_err(|e| format!("Could not install update: {e}"))?;
    app.restart();
}

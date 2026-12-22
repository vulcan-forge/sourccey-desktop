//! Read-only local diagnostics. Never included in an agent's context.
use serde_json::Value;
#[tauri::command]
pub async fn studio_hardware() -> Result<Value, String> {
    if !cfg!(windows) {
        return Err("Hardware diagnostics currently support Windows.".into());
    }
    let root = std::env::var_os("SystemRoot").ok_or("Windows system directory unavailable.")?;
    let mut cmd = tokio::process::Command::new(
        std::path::PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    );
    crate::utils::windows_process::configure_tokio_command(&mut cmd);
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        include_str!("hardware_info.ps1"),
    ])
    .kill_on_drop(true);
    let result = tokio::time::timeout(std::time::Duration::from_secs(12), cmd.output())
        .await
        .map_err(|_| "Hardware check timed out.")?
        .map_err(|_| "Hardware check unavailable.")?;
    serde_json::from_slice(&result.stdout)
        .map_err(|_| "Windows hardware information unavailable.".into())
}
#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "reads local hardware inventory"]
    async fn local_inventory() {
        let v = super::studio_hardware().await.unwrap();
        assert!(v["ram"].as_f64().is_some_and(|n| n > 0.0));
        assert!(v["cpu"].is_string());
        println!("{} graphics adapters", v["gpus"].as_array().unwrap().len());
    }
}

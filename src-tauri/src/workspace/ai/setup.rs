//! Interactive desktop-only setup. Never registered as a robot/agent tool.
use super::{codex, subscription};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha512};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::sync::Mutex;
static SETUP: Mutex<Option<tokio::sync::oneshot::Sender<()>>> = Mutex::const_new(None);
const PACKAGES: &str = include_str!("agent-packages.json");

pub(super) fn managed(name: &str) -> Option<PathBuf> {
    Some(
        dirs::data_local_dir()?
            .join("Sourccey")
            .join("agents")
            .join(name.trim_end_matches(".exe"))
            .join(name),
    )
}
fn package(provider: &str) -> Result<(String, String), String> {
    let os = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return Err("Unsupported processor.".into()),
    };
    let packages: serde_json::Value =
        serde_json::from_str(PACKAGES).map_err(|_| "Invalid agent list.")?;
    let entry = &packages[format!("{provider}-{os}-{arch}")];
    let url = entry["url"]
        .as_str()
        .ok_or("No installer for this platform.")?;
    let digest = entry["sha512"].as_str().ok_or("Missing checksum.")?;
    Ok((url.into(), digest.into()))
}

fn unpack(bytes: &[u8], digest: &str, name: &str, target: &Path) -> Result<(), String> {
    if STANDARD.encode(Sha512::digest(bytes)) != digest {
        return Err("Package checksum mismatch. Nothing installed.".into());
    }
    let parent = target.parent().ok_or("Missing local app folder.")?;
    std::fs::create_dir_all(parent).map_err(|_| "Cannot create agent folder.")?;
    let stage = tempfile::tempdir_in(parent).map_err(|_| "Cannot stage agent.")?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
    let invalid = "Incomplete agent package.";
    for item in archive.entries().map_err(|_| invalid)? {
        let mut item = item.map_err(|_| invalid)?;
        if !item.header().entry_type().is_file() {
            continue;
        }
        let path = item.path().map_err(|_| invalid)?;
        let Some(file) = path.file_name().and_then(|v| v.to_str()) else {
            continue;
        };
        if file != name
            && !(name.starts_with("codex")
                && matches!(
                    file,
                    "codex-command-runner.exe" | "codex-windows-sandbox-setup.exe"
                ))
        {
            continue;
        }
        let out = stage.path().join(file);
        item.unpack(&out)
            .map_err(|_| "Could not extract the agent. Check available space.")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(out, std::fs::Permissions::from_mode(0o700))
                .map_err(|_| invalid)?;
        }
    }
    if !stage.path().join(name).is_file() {
        return Err(invalid.into());
    }
    std::fs::rename(stage.path(), target)
        .map_err(|_| "Could not save the agent installation.".into())
}

async fn install(provider: &str, name: &str) -> Result<(), String> {
    let dest = managed(name).ok_or("Local app folder unavailable.")?;
    let (url, digest) = package(provider)?;
    let err = "Download failed. Check your network and retry.";
    let mut response = reqwest::Client::builder()
        .timeout(Duration::from_secs(240))
        .build()
        .map_err(|_| err)?
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| err)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| err)? {
        if bytes.len() + chunk.len() > 300 * 1024 * 1024 {
            return Err("Unexpected package size.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let file = name.to_owned();
    tokio::task::spawn_blocking(move || unpack(&bytes, &digest, &file, dest.parent().unwrap()))
        .await
        .map_err(|_| "Installation interrupted.")?
}

async fn signed_in(provider: &str) -> bool {
    if provider == "codex" {
        codex::check().await.is_ok()
    } else {
        subscription::check().await.is_ok()
    }
}
async fn perform(provider: &str, name: &str, action: &str) -> Result<String, String> {
    if action == "install" {
        if subscription::find_client(name).is_none() {
            install(provider, name).await?;
        }
        return Ok("installed".into());
    }
    let Some(path) = subscription::find_client(name) else {
        return Ok("missing".into());
    };
    if signed_in(provider).await {
        return Ok("ready".into());
    }
    if action == "probe" {
        return Ok("login".into());
    }
    let dir = subscription::WorkingDirectory::new()
        .map_err(|_| "Cannot create temporary sign-in directory.")?;
    let mut command = subscription::command(&path);
    command
        .current_dir(&dir.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    if provider == "codex" {
        command.arg("login");
    } else {
        command.args(["auth", "login"]);
    }
    let status = tokio::time::timeout(Duration::from_secs(240), command.status())
        .await
        .map_err(|_| "Sign-in expired. Try again.")?
        .map_err(|_| "Could not start sign-in.")?;
    if !status.success() || !signed_in(provider).await {
        return Err("Sign-in was not completed. Use a subscription account and retry.".into());
    }
    Ok("ready".into())
}
#[tauri::command]
pub async fn agent_setup(provider: String, action: String) -> Result<String, String> {
    if action == "cancel" {
        if let Some(sender) = SETUP.lock().await.take() {
            let _ = sender.send(());
        }
        return Ok("cancelled".into());
    }
    if !matches!(provider.as_str(), "codex" | "claude")
        || !matches!(action.as_str(), "probe" | "install" | "login")
    {
        return Err("Unsupported setup request.".into());
    }
    let name = format!("{provider}{}", std::env::consts::EXE_SUFFIX);
    if action == "probe" {
        return perform(&provider, &name, &action).await;
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let mut lock = SETUP.lock().await;
        if lock.is_some() {
            return Err("Another sign-in is in progress.".into());
        }
        *lock = Some(tx);
    }
    tokio::select! {
     biased;
     _=rx=>Ok("cancelled".into()),
     result=perform(&provider,&name,&action)=>{ SETUP.lock().await.take(); result }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_pinned_clients() {
        assert!(package("unknown").is_err());
        for provider in ["codex", "claude"] {
            let (url, digest) = package(provider).unwrap();
            assert!(url.starts_with("https://registry.npmjs.org/"));
            assert_eq!(STANDARD.decode(digest).unwrap().len(), 64);
        }
    }
    #[test]
    fn checks_before_extracting() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("test");
        assert!(unpack(b"invalid", "wrong", "codex", &target).is_err());
        assert!(!target.exists());
    }
    #[test]
    #[ignore = "downloads official packages to a temporary test directory"]
    fn verify_downloads() {
        let dir = tempfile::tempdir().unwrap();
        for provider in ["claude", "codex"] {
            let (url, digest) = package(provider).unwrap();
            let data = reqwest::blocking::get(url)
                .unwrap()
                .error_for_status()
                .unwrap()
                .bytes()
                .unwrap();
            let name = format!("{provider}{}", std::env::consts::EXE_SUFFIX);
            let path = dir.path().join(provider);
            unpack(&data, &digest, &name, &path).unwrap();
            assert!(path.join(name).is_file());
        }
    }
}

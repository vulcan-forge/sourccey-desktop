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
type Progress = tauri::ipc::Channel<serde_json::Value>;
struct ActiveSetup {
    provider: String,
    cancel: tokio::sync::oneshot::Sender<()>,
}
static SETUP: Mutex<Option<ActiveSetup>> = Mutex::const_new(None);

fn report(channel: &Progress, stage: &str, received: usize, total: Option<u64>) {
    let _ = channel.send(serde_json::json!({"stage":stage,"received":received,"total":total}));
}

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
    if name.starts_with("agy") {
        let out = stage.path().join(name);
        std::fs::write(&out, bytes).map_err(|_| "Could not stage Antigravity.")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(out, std::fs::Permissions::from_mode(0o700))
                .map_err(|_| "Cannot set executable permissions.")?;
        }
        return std::fs::rename(stage.path(), target)
            .map_err(|_| "Cannot install Antigravity.".into());
    }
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

async fn install(provider: &str, name: &str, progress: &Progress) -> Result<(), String> {
    let dest = managed(name).ok_or("Local app folder unavailable.")?;
    if provider == "grok" {
        let root = dest.parent().unwrap().parent().unwrap();
        std::fs::create_dir_all(root).map_err(|_| "Cannot create agents folder.")?;
        let stage = tempfile::tempdir_in(root).map_err(|_| "Cannot stage Grok Build.")?;
        let sdk = stage.path().join("sdk");
        let bun = format!("bun{}", std::env::consts::EXE_SUFFIX);
        download(provider, &bun, sdk.clone(), progress).await?;
        for (name, data) in [
            ("package.json", include_str!("grok/package.json")),
            ("bun.lock", include_str!("grok/bun.lock")),
            ("studio.mjs", include_str!("grok/studio.mjs")),
        ] {
            std::fs::write(sdk.join(name), data).map_err(|_| "Cannot stage Grok Build SDK.")?;
        }
        report(progress, "dependencies", 0, None);
        let mut install = subscription::command(&sdk.join(&bun));
        install
            .current_dir(&sdk)
            .args([
                "install",
                "--frozen-lockfile",
                "--ignore-scripts",
                "--no-progress",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        let err = "Could not install the pinned Grok Build SDK.";
        if !tokio::time::timeout(Duration::from_secs(180), install.status())
            .await
            .map_err(|_| err)?
            .map_err(|_| err)?
            .success()
        {
            return Err(err.into());
        }
        return std::fs::rename(sdk, dest.parent().unwrap())
            .map_err(|_| "Cannot save Grok Build.".into());
    }
    download(provider, name, dest.parent().unwrap().to_owned(), progress).await
}
async fn download(
    provider: &str,
    name: &str,
    dest: PathBuf,
    progress: &Progress,
) -> Result<(), String> {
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
    let total = response.content_length().filter(|n| *n > 0);
    report(progress, "download", 0, total);
    let mut last = std::time::Instant::now();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| err)? {
        if bytes.len() + chunk.len() > 512 * 1024 * 1024 {
            return Err("Unexpected package size.".into());
        }
        bytes.extend_from_slice(&chunk);
        if last.elapsed() >= Duration::from_millis(125) {
            report(progress, "download", bytes.len(), total);
            last = std::time::Instant::now();
        }
    }
    report(progress, "verify", bytes.len(), total);
    let file = name.to_owned();
    // Keep the final rename on the cancellable task. A detached extraction
    // can only finish writing its private temporary directory.
    let parent = dest.parent().ok_or("Missing installation folder.")?;
    std::fs::create_dir_all(parent).map_err(|_| "Cannot create agents folder.")?;
    let stage = tempfile::tempdir_in(parent).map_err(|_| "Cannot stage agent.")?;
    let stage = tokio::task::spawn_blocking(move || {
        unpack(&bytes, &digest, &file, &stage.path().join("verified"))?;
        Ok::<_, String>(stage)
    })
    .await
    .map_err(|_| "Installation interrupted.")??;
    std::fs::rename(stage.path().join("verified"), dest)
        .map_err(|_| "Could not save the agent installation.".into())
}

pub(super) fn client(provider: &str, name: &str) -> Option<PathBuf> {
    if provider == "grok" {
        let path = managed(name)?.with_file_name(format!("bun{}", std::env::consts::EXE_SUFFIX));
        return path.is_file().then_some(path);
    }
    subscription::find_client(name)
}
pub(super) fn name(provider: &str) -> String {
    let bin = match provider {
        "antigravity" => "agy",
        "grok" => "grok-1.6.1",
        _ => provider,
    };
    format!("{bin}{}", std::env::consts::EXE_SUFFIX)
}
async fn signed_in(provider: &str) -> bool {
    match provider {
        "codex" => codex::check().await.is_ok(),
        "claude" => subscription::check().await.is_ok(),
        _ => super::additional::check(provider).await.is_ok(),
    }
}
async fn perform(
    provider: &str,
    name: &str,
    action: &str,
    progress: &Progress,
) -> Result<String, String> {
    if action == "install" {
        if client(provider, name).is_none() {
            install(provider, name, progress).await?;
        }
        return Ok("installed".into());
    }
    let Some(path) = client(provider, name) else {
        return Ok("missing".into());
    };
    if signed_in(provider).await {
        return Ok("ready".into());
    }
    if provider == "claude" {
        return Ok("api".into());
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
    if provider == "grok" {
        command.arg(path.with_file_name("studio.mjs")).arg("login");
    } else {
        command.arg("login");
    }
    report(progress, "browser", 0, None);
    let status = tokio::time::timeout(Duration::from_secs(240), command.status())
        .await
        .map_err(|_| "Sign-in expired. Try again.")?
        .map_err(|_| "Could not start sign-in.")?;
    report(progress, "check", 0, None);
    if !status.success() || !signed_in(provider).await {
        return Err("Sign-in was not completed. Use a subscription account and retry.".into());
    }
    Ok("ready".into())
}
#[tauri::command]
pub async fn agent_setup(
    provider: String,
    action: String,
    on_progress: Progress,
) -> Result<String, String> {
    if action == "cancel" {
        let mut lock = SETUP.lock().await;
        if lock
            .as_ref()
            .is_some_and(|active| active.provider == provider)
        {
            if let Some(active) = lock.take() {
                let _ = active.cancel.send(());
            }
        }
        return Ok("cancelled".into());
    }
    if !matches!(
        provider.as_str(),
        "codex" | "claude" | "grok" | "antigravity"
    ) || !matches!(action.as_str(), "probe" | "install" | "login")
    {
        return Err("Unsupported setup request.".into());
    }
    let name = name(&provider);
    if action == "probe" {
        return perform(&provider, &name, &action, &on_progress).await;
    }
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    {
        let mut lock = SETUP.lock().await;
        if lock.is_some() {
            return Err("Another sign-in is in progress.".into());
        }
        *lock = Some(ActiveSetup {
            provider: provider.clone(),
            cancel: tx,
        });
    }
    tokio::select! {
     biased;
     _=&mut rx=>Ok("cancelled".into()),
     result=perform(&provider,&name,&action,&on_progress)=>{
        let mut lock=SETUP.lock().await;
        if rx.try_recv().is_ok() {
            return Ok("cancelled".into());
        }
        lock.take();
        result
     }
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
    fn additional_installers() {
        for id in ["grok", "antigravity"] {
            if id == "grok" && cfg!(all(windows, target_arch = "aarch64")) {
                continue;
            }
            let (url, digest) = package(id).unwrap();
            assert!(url.starts_with(if id == "grok" {
                "https://registry.npmjs.org/@oven/bun-"
            } else {
                "https://storage.googleapis.com/antigravity-public/"
            }));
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

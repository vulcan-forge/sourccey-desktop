//! Optional, fixed Windows x64 CPU distribution. No installer, Python or GPU required.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    process::Stdio,
    sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    time::Duration,
};
use tokio::io::AsyncWriteExt;

const BINARIES: &str = include_str!("whisper/binaries.txt");
const MODEL: &str = "base.en.bin";
const MODEL_HASH: &str = "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002";
const ENGINE_HASH: &str = "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b";
const MODEL_BYTES: u64 = 147964211;
const ENGINE_BYTES: u64 = 9168428;
const ENGINE_URL: &str =
    "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip";
const MODEL_URL:&str="https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en.bin";
const SAMPLE: &[u8] = include_bytes!("whisper/sample.wav");
pub const ID: &str = "whisper-base";
pub const SUPPORTED: bool = cfg!(all(target_os = "windows", target_arch = "x86_64"));
pub static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static BYTES: AtomicU64 = AtomicU64::new(0);
static CANCEL: AtomicBool = AtomicBool::new(false);
static INSTALLING: AtomicBool = AtomicBool::new(false);

fn binaries() -> impl Iterator<Item = (&'static str, &'static str)> {
    BINARIES.lines().filter_map(|line| line.split_once(' '))
}
pub fn installed(dir: &Path) -> bool {
    dir.join(MODEL)
        .metadata()
        .is_ok_and(|v| v.len() == MODEL_BYTES)
        && binaries().all(|(name, _)| dir.join(name).is_file())
}
fn verify(dir: &Path) -> Result<(), String> {
    let invalid = "Whisper files changed. Reinstall Whisper Base.";
    if !installed(dir) || dir.is_symlink() {
        return Err(invalid.into());
    }
    // ggml loads CPU plugins dynamically. Reject additional files, including unknown DLLs.
    if fs::read_dir(dir).map_err(|_| invalid)?.count() != binaries().count() + 1 {
        return Err(invalid.into());
    }
    for (name, hash) in binaries().chain([(MODEL, MODEL_HASH)]) {
        let file = dir.join(name);
        if file.is_symlink() {
            return Err(invalid.into());
        }
        let mut reader = fs::File::open(file).map_err(|_| invalid)?;
        let mut sha = Sha256::new();
        std::io::copy(&mut reader, &mut sha).map_err(|_| invalid)?;
        if format!("{:x}", sha.finalize()) != hash {
            return Err(invalid.into());
        }
    }
    Ok(())
}
pub async fn checked(dir: &Path) -> Result<(), String> {
    let path = dir.to_owned();
    tokio::task::spawn_blocking(move || verify(&path))
        .await
        .map_err(|_| "Whisper verification interrupted.")?
}
fn check_cancel() -> Result<(), String> {
    if CANCEL.load(Relaxed) {
        Err("Installation cancelled.".into())
    } else {
        Ok(())
    }
}
fn download(url: &str, hash: &str, size: u64, mut out: impl Write) -> Result<(), String> {
    let offline = "Whisper download failed. Check your network and retry.";
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|_| offline)?;
    let mut response = client
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|_| offline)?;
    let mut buffer = [0; 65536];
    let mut total = 0;
    let mut digest = Sha256::new();
    loop {
        check_cancel()?;
        let n = response.read(&mut buffer).map_err(|_| offline)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > size {
            return Err("Unexpected Whisper file size.".into());
        }
        digest.update(&buffer[..n]);
        out.write_all(&buffer[..n])
            .map_err(|_| "Cannot save Whisper. Check free space.")?;
        BYTES.fetch_add(n as u64, Relaxed);
    }
    if total != size || format!("{:x}", digest.finalize()) != hash {
        return Err("Whisper download failed verification.".into());
    }
    Ok(())
}
fn install(dir: &Path) -> Result<(), String> {
    let parent = dir.parent().ok_or("Missing package directory.")?;
    let io = "Cannot create Whisper package. Check disk space.";
    fs::create_dir_all(parent).map_err(|_| io)?;
    let staged = tempfile::tempdir_in(parent).map_err(|_| io)?;
    let mut archive = Vec::new();
    download(ENGINE_URL, ENGINE_HASH, ENGINE_BYTES, &mut archive)?;
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(archive))
        .map_err(|_| "Invalid Whisper archive.")?;
    for (name, _) in binaries() {
        let mut entry = zip
            .by_name(&format!("Release/{name}"))
            .map_err(|_| "Missing Whisper component.")?;
        let mut dest = fs::File::create(staged.path().join(name)).map_err(|_| io)?;
        std::io::copy(&mut entry, &mut dest).map_err(|_| io)?;
    }
    download(
        MODEL_URL,
        MODEL_HASH,
        MODEL_BYTES,
        fs::File::create(staged.path().join(MODEL)).map_err(|_| io)?,
    )?;
    verify(staged.path())?;
    check_cancel()?;
    if dir.exists() {
        remove(dir)?;
    }
    fs::rename(staged.path(), dir).map_err(|_| io)?;
    Ok(())
}
fn remove(dir: &Path) -> Result<(), String> {
    if dir.is_symlink() {
        return Err("Invalid Whisper directory.".into());
    }
    if dir.exists() {
        fs::remove_dir_all(dir).map_err(|_| "Could not remove the Whisper package.")?;
    }
    Ok(())
}
pub async fn transcribe(dir: &Path, wav: Vec<u8>) -> Result<String, String> {
    let mut cmd = tokio::process::Command::new(dir.join("whisper-cli.exe"));
    crate::utils::windows_process::configure_tokio_command(&mut cmd);
    cmd.current_dir(dir)
        .args([
            "-m", MODEL, "-l", "en", "-t", "4", "-nt", "-np", "-ng", "-otxt", "-of", "-", "-f", "-",
        ])
        .env_remove("GGML_BACKEND_PATH")
        .env_remove("GGML_CPU_VARIANT")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let failed = "Whisper could not run. Test the package or reinstall it.";
    let mut child = cmd.spawn().map_err(|_| failed)?;
    let result = tokio::time::timeout(Duration::from_secs(60), async move {
        let mut input = child.stdin.take().ok_or(failed)?;
        input.write_all(&wav).await.map_err(|_| failed)?;
        drop(input);
        child.wait_with_output().await.map_err(|_| failed)
    })
    .await
    .map_err(|_| "Whisper took too long.")??;
    if !result.status.success() {
        return Err(failed.into());
    }
    let text = String::from_utf8(result.stdout)
        .map_err(|_| failed)?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() || text.starts_with("[BLANK_AUDIO]") || text.len() > 4000 {
        return Err("No clear speech. Try again.".into());
    }
    Ok(text)
}
async fn sample(dir: &Path) -> Result<String, String> {
    checked(dir).await?;
    let text = transcribe(dir, SAMPLE.to_vec()).await?;
    if !text.to_lowercase().contains("microphone") {
        return Err("Sample transcription failed.".into());
    }
    Ok(text)
}
#[tauri::command]
pub async fn whisper_package(app: tauri::AppHandle, action: String) -> Result<Value, String> {
    let dir = super::model_root(&app)?.join(ID);
    if action == "licenses" {
        return Ok(json!([include_str!("whisper/cli-license.txt"), include_str!("whisper/model-license.txt")]));
    }
    if action == "status" {
        return Ok(
            json!({"supported":SUPPORTED,"installed":installed(&dir),"installing":INSTALLING.load(Relaxed),
        "bytes":BYTES.load(Relaxed),"total":MODEL_BYTES+ENGINE_BYTES}),
        );
    }
    if !SUPPORTED {
        return Err("Whisper Base currently supports Windows x64.".into());
    }
    if action == "cancel" {
        CANCEL.store(true, Relaxed);
        return Ok(Value::Null);
    }
    let _lock = LOCK.try_lock().map_err(|_| "Whisper is already in use.")?;
    match action.as_str() {
        "test" => return Ok(json!(sample(&dir).await?)),
        "remove" => remove(&dir)?,
        "install" => {
            CANCEL.store(false, Relaxed);
            BYTES.store(0, Relaxed);
            INSTALLING.store(true, Relaxed);
            let result = tokio::task::spawn_blocking(move || install(&dir)).await;
            INSTALLING.store(false, Relaxed);
            result.map_err(|_| "Installation interrupted.")??;
        }
        _ => return Err("Unknown Whisper action.".into()),
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_manifest_and_missing_files() {
        assert!(binaries().all(|(file, hash)| !file.contains(['/', '\\']) && hash.len() == 64));
        assert!(binaries().any(|(file, _)| file == "whisper-cli.exe"));
        assert!(verify(tempfile::tempdir().unwrap().path()).is_err());
    }
    #[tokio::test]
    #[ignore = "downloads the two pinned upstream files, runs synthetic speech locally"]
    async fn whisper_end_to_end() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(ID);
        let dir = path.clone();
        tokio::task::spawn_blocking(move || install(&dir))
            .await
            .unwrap()
            .unwrap();
        println!("{}", sample(&path).await.unwrap());
        fs::write(path.join("rogue.dll"), b"").unwrap();
        assert!(checked(&path).await.is_err());
        remove(&path).unwrap();
        assert!(!path.exists());
    }
}

//! Public Hugging Face policy content. Immutable revisions; data-only downloads; no remote code.
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};
const HUB: &str = "https://huggingface.co";
const MAX_BYTES: u64 = 500 * 1024 * 1024 * 1024;
const RECEIPT: &str = ".sourccey-model.json";
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelFile {
    path: String,
    size: u64,
    hash: String,
    algorithm: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    id: String,
    package_id: String,
    repo_id: String,
    revision: String,
    policy_type: String,
    total_bytes: u64,
    files: Vec<ModelFile>,
    input_features: Value,
    output_features: Value,
    license: Option<String>,
    created_at: i64,
    #[serde(default)]
    available_bytes: Option<u64>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadStatus {
    running: bool,
    status: String,
    model_id: Option<String>,
    repo_id: Option<String>,
    downloaded_bytes: u64,
    total_bytes: u64,
    current_file: Option<String>,
    error: Option<String>,
    plan: Option<Plan>,
}
struct Control {
    status: DownloadStatus,
    cancel: Arc<AtomicBool>,
}
static JOB: OnceLock<Mutex<Control>> = OnceLock::new();
static PLANS: OnceLock<Mutex<HashMap<String, Plan>>> = OnceLock::new();
fn job() -> std::sync::MutexGuard<'static, Control> {
    JOB.get_or_init(|| {
        Mutex::new(Control {
            status: DownloadStatus::default(),
            cancel: Arc::new(AtomicBool::new(false)),
        })
    })
    .lock()
    .unwrap_or_else(|e| e.into_inner())
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn hex_digest(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn safe_segment(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && s != "."
        && !s.contains("..")
        && !s.starts_with('.')
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}
fn valid_repo(repo: &str) -> bool {
    let parts: Vec<_> = repo.split('/').collect();
    parts.len() == 2 && parts.iter().all(|p| safe_segment(p))
}
fn safe_file(path: &str) -> bool {
    if path.len() > 240
        || !path
            .split('/')
            .all(|p| safe_segment(p) && !p.ends_with('.'))
    {
        return false;
    }
    if path.split('/').any(|p| {
        let base = p.split('.').next().unwrap_or("").to_ascii_uppercase();
        matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (1..=9).any(|n| base == format!("COM{n}") || base == format!("LPT{n}"))
    }) {
        return false;
    }
    [".json", ".safetensors", ".model", ".txt", ".tiktoken"]
        .iter()
        .any(|ext| path.ends_with(ext))
}
fn http_client() -> Result<Client, String> {
    Client::builder()
        .user_agent("SourcceyDesktop/package-manager")
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .https_only(true)
        .build()
        .map_err(err)
}
fn response_error(status: reqwest::StatusCode) -> String {
    if matches!(status.as_u16(), 401 | 403) {
        "This release requires Hugging Face access. This downloader currently supports public, ungated models.".into()
    } else {
        format!(
            "Model server returned HTTP {}. Check the repository/revision and try again.",
            status.as_u16()
        )
    }
}
fn read_json(client: &Client, url: &str, limit: u64) -> Result<Value, String> {
    let response = client
        .get(url)
        .send()
        .map_err(|_| "Could not reach the model server. Try again.".to_string())?;
    if !response.status().is_success() {
        return Err(response_error(response.status()));
    }
    let mut bytes = Vec::new();
    response
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() as u64 > limit {
        return Err("Model metadata exceeds the supported size.".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "Model server returned invalid metadata.".into())
}
fn make_plan(repo: &str, metadata: &Value, config: &Value) -> Result<Plan, String> {
    if !valid_repo(repo) {
        return Err("Use a Hugging Face repository in owner/model format.".into());
    }
    let revision = metadata["sha"]
        .as_str()
        .filter(|s| hex_digest(s, 40))
        .ok_or("Missing immutable model revision.")?;
    let policy_type = config["type"]
        .as_str()
        .filter(|s| safe_segment(s))
        .ok_or("This is not a LeRobot policy: config.json must declare a policy type.")?;
    if !config["input_features"].is_object() || !config["output_features"].is_object() {
        return Err("The policy must declare its input_features and output_features.".into());
    }
    let siblings = metadata["siblings"]
        .as_array()
        .ok_or("Missing model file metadata.")?;
    if siblings.len() > 4096 {
        return Err("This model contains too many files.".into());
    }
    let mut files = vec![];
    let mut seen = HashSet::new();
    let mut total_bytes = 0u64;
    for item in siblings {
        let path = item["rfilename"]
            .as_str()
            .ok_or("Missing model filename.")?;
        if !safe_file(path) {
            continue;
        }
        if !seen.insert(path.to_ascii_lowercase()) {
            return Err("Model filenames collide on this platform.".into());
        }
        let size = item["size"].as_u64().ok_or("Missing model file size.")?;
        let (algorithm, hash) = if let Some(sha) = item["lfs"]["sha256"].as_str() {
            if !hex_digest(sha, 64) {
                return Err("Invalid model file checksum.".into());
            }
            ("sha256", sha)
        } else {
            let sha = item["blobId"]
                .as_str()
                .filter(|s| hex_digest(s, 40))
                .ok_or("Missing model file checksum.")?;
            ("git-sha1", sha)
        };
        total_bytes = total_bytes
            .checked_add(size)
            .filter(|n| *n <= MAX_BYTES)
            .ok_or("Model exceeds the 500 GB download limit.")?;
        files.push(ModelFile {
            path: path.into(),
            size,
            hash: hash.into(),
            algorithm: algorithm.into(),
        });
    }
    if !files.iter().any(|f| f.path == "config.json")
        || !files.iter().any(|f| f.path.ends_with(".safetensors"))
    {
        return Err("A root config.json and safetensors policy weights are required. Pickle weights and custom Python code are not downloaded.".into());
    }
    // Reject file/directory collisions before making any local changes.
    for f in &files {
        if files.iter().any(|other| {
            other
                .path
                .to_ascii_lowercase()
                .starts_with(&format!("{}/", f.path.to_ascii_lowercase()))
        }) {
            return Err("Model contains conflicting file paths.".into());
        }
    }
    let id = format!("{:x}", Sha256::digest(format!("lerobot:{repo}@{revision}")));
    Ok(Plan {
        id,
        package_id: "lerobot".into(),
        repo_id: repo.into(),
        revision: revision.into(),
        policy_type: policy_type.into(),
        total_bytes,
        files,
        input_features: config["input_features"].clone(),
        output_features: config["output_features"].clone(),
        license: metadata["cardData"]["license"].as_str().map(str::to_owned),
        created_at: chrono::Utc::now().timestamp(),
        available_bytes: None,
    })
}
fn validate_plan(plan: &Plan) -> Result<(), String> {
    let expected = format!(
        "{:x}",
        Sha256::digest(format!("lerobot:{}@{}", plan.repo_id, plan.revision))
    );
    let total = plan
        .files
        .iter()
        .try_fold(0u64, |n, f| n.checked_add(f.size));
    let mut names = HashSet::new();
    if plan.package_id != "lerobot"
        || !valid_repo(&plan.repo_id)
        || !hex_digest(&plan.revision, 40)
        || plan.id != expected
        || plan.files.len() > 4096
        || total != Some(plan.total_bytes)
        || plan.total_bytes > MAX_BYTES
        || !plan.files.iter().any(|f| f.path == "config.json")
        || !plan.files.iter().any(|f| f.path.ends_with(".safetensors"))
        || plan.files.iter().any(|f| {
            !safe_file(&f.path)
                || !names.insert(f.path.to_ascii_lowercase())
                || match f.algorithm.as_str() {
                    "sha256" => !hex_digest(&f.hash, 64),
                    "git-sha1" => !hex_digest(&f.hash, 40),
                    _ => true,
                }
        })
    {
        return Err("Invalid model download record. Review this model again.".into());
    }
    Ok(())
}

pub fn resolve_managed(root: &Path, input: &str) -> Result<Option<String>, String> {
    let models = root.join("models");
    let input_path = Path::new(input);
    let canonical = fs::canonicalize(input_path).ok();
    let canonical_models = fs::canonicalize(&models).ok();
    let managed = input_path.starts_with(&models)
        || canonical
            .as_ref()
            .zip(canonical_models.as_ref())
            .is_some_and(|(p, r)| p.starts_with(r));
    let id = if hex_digest(input, 64) {
        input.to_owned()
    } else if managed {
        canonical
            .as_ref()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .ok_or("Model is missing. Download it again.")?
            .to_owned()
    } else {
        return Ok(None);
    };
    if !hex_digest(&id, 64) {
        return Err("Choose a downloaded model root, not a file inside it.".into());
    }
    let path = models.join(id);
    if fs::symlink_metadata(&path)
        .map_err(err)?
        .file_type()
        .is_symlink()
    {
        return Err("Linked model content is not supported.".into());
    }
    let plan: Plan =
        serde_json::from_slice(&fs::read(path.join(RECEIPT)).map_err(err)?).map_err(err)?;
    validate_plan(&plan)?;
    for file in &plan.files {
        if !verify(&path.join(&file.path), file)? {
            return Err(
                "Model integrity check failed. Remove it and download again before running.".into(),
            );
        }
    }
    Ok(Some(path.to_string_lossy().into_owned()))
}
#[tauri::command]
pub async fn preview_package_model(
    app: tauri::AppHandle,
    package_id: String,
    repo_id: String,
    revision: Option<String>,
) -> Result<Plan, String> {
    super::driver(&package_id)?;
    let repo_id = repo_id.trim().to_owned();
    if !valid_repo(&repo_id) {
        return Err("Use a Hugging Face repository in owner/model format.".into());
    }
    let revision = revision
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "main".into());
    if !safe_segment(&revision) {
        return Err("Use a commit, tag or branch without slashes.".into());
    }
    let root = super::model_root(&app)?;
    let plan = tauri::async_runtime::spawn_blocking(move || {
        let client = http_client()?;
        let metadata = read_json(
            &client,
            &format!("{HUB}/api/models/{repo_id}/revision/{revision}?blobs=true"),
            8 * 1024 * 1024,
        )?;
        let sha = metadata["sha"]
            .as_str()
            .filter(|s| hex_digest(s, 40))
            .ok_or("Missing immutable model revision.")?;
        let config = read_json(
            &client,
            &format!("{HUB}/{repo_id}/resolve/{sha}/config.json"),
            1024 * 1024,
        )?;
        let mut plan = make_plan(&repo_id, &metadata, &config)?;
        fs::create_dir_all(&root).map_err(err)?;
        plan.available_bytes = fs2::available_space(&root).ok();
        Ok::<_, String>(plan)
    })
    .await
    .map_err(err)??;
    let mut plans = PLANS.get_or_init(Default::default).lock().map_err(err)?;
    plans.retain(|_, p| chrono::Utc::now().timestamp() - p.created_at < 1800);
    if plans.len() >= 20 {
        plans.clear();
    }
    plans.insert(plan.id.clone(), plan.clone());
    Ok(plan)
}
fn checked_dir(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if fs::symlink_metadata(root).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("Linked package storage is not supported.".into());
    }
    fs::create_dir_all(root).map_err(err)?;
    let mut path = root.to_path_buf();
    for component in relative.split('/') {
        if !safe_segment(component) {
            return Err("Invalid package storage path.".into());
        }
        path.push(component);
        if fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err("Package storage cannot contain symbolic links.".into());
        }
        fs::create_dir_all(&path).map_err(err)?;
    }
    Ok(path)
}
fn storage_lock(root: &Path) -> Result<fs::File, String> {
    checked_dir(root, "models")?;
    let path = root.join("content.lock");
    if fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("Linked package storage is not supported.".into());
    }
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(err)?;
    fs2::FileExt::try_lock_exclusive(&file).map_err(|_| {
        "Another Sourccey Desktop window is changing model storage. Wait for it to finish."
            .to_string()
    })?;
    Ok(file)
}
fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    let mut file = fs::File::create(&tmp).map_err(err)?;
    file.write_all(&serde_json::to_vec_pretty(value).map_err(err)?)
        .map_err(err)?;
    file.sync_all().map_err(err)?;
    if path.exists() {
        fs::remove_file(path).map_err(err)?;
    }
    fs::rename(tmp, path).map_err(err)
}
fn verify(path: &Path, file: &ModelFile) -> Result<bool, String> {
    if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("Linked model files are not supported.".into());
    }
    let mut reader = match fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(err(e)),
    };
    if reader.metadata().map_err(err)?.len() != file.size {
        return Ok(false);
    }
    let mut sha256 = Sha256::new();
    let mut sha1 = sha1::Sha1::new();
    sha1.update(format!("blob {}\0", file.size).as_bytes());
    let mut buffer = [0; 128 * 1024];
    loop {
        let n = reader.read(&mut buffer).map_err(err)?;
        if n == 0 {
            break;
        }
        sha256.update(&buffer[..n]);
        sha1.update(&buffer[..n]);
    }
    Ok(match file.algorithm.as_str() {
        "sha256" => format!("{:x}", sha256.finalize()) == file.hash,
        "git-sha1" => format!("{:x}", sha1.finalize()) == file.hash,
        _ => false,
    })
}
fn cancelled(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        Err("Download cancelled. Verified files and partial downloads are kept for retry.".into())
    } else {
        Ok(())
    }
}
fn download_file(
    client: &Client,
    url: &str,
    root: &Path,
    file: &ModelFile,
    cancel: &AtomicBool,
    mut progress: impl FnMut(u64),
) -> Result<PathBuf, String> {
    let blobs = checked_dir(root, "blobs")?;
    let target = blobs.join(format!("{}-{}", file.algorithm, file.hash));
    if verify(&target, file)? {
        progress(file.size);
        return Ok(target);
    }
    let partial = target.with_extension("part");
    if fs::symlink_metadata(&partial).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("Linked partial files are not supported.".into());
    }
    let mut offset = fs::metadata(&partial).map(|m| m.len()).unwrap_or(0);
    if offset > file.size {
        fs::remove_file(&partial).map_err(err)?;
        offset = 0;
    }
    if file.size == 0 && !partial.exists() {
        fs::write(&partial, []).map_err(err)?;
    }
    while offset < file.size {
        cancelled(cancel)?;
        // Bounded requests keep large downloads resumable and cancellation responsive.
        let end = (offset + 8 * 1024 * 1024 - 1).min(file.size - 1);
        let mut response = client
            .get(url)
            .header(reqwest::header::RANGE, format!("bytes={offset}-{end}"))
            .send()
            .map_err(|_| "The download connection failed. Retry to resume.".to_string())?;
        if !response.status().is_success() {
            return Err(response_error(response.status()));
        }
        let expected = format!("bytes {offset}-{end}/{}", file.size);
        if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
            if response
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                != Some(expected.as_str())
            {
                return Err(
                    "The server returned an invalid download range. Retry the download.".into(),
                );
            }
        } else if offset != 0 || end + 1 != file.size {
            return Err("This server does not support resumable downloads.".into());
        }
        let mut output = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(offset == 0)
            .append(offset > 0)
            .open(&partial)
            .map_err(err)?;
        let mut bytes = offset;
        progress(bytes);
        let mut buffer = [0; 128 * 1024];
        loop {
            cancelled(cancel)?;
            let n = response
                .read(&mut buffer)
                .map_err(|_| "Download interrupted. Retry to resume.".to_string())?;
            if n == 0 {
                break;
            }
            bytes = bytes
                .checked_add(n as u64)
                .filter(|n| *n <= end + 1)
                .ok_or("Download exceeded its declared size.")?;
            output.write_all(&buffer[..n]).map_err(err)?;
            progress(bytes);
        }
        output.sync_all().map_err(err)?;
        if bytes != end + 1 {
            return Err("Download interrupted. Retry to resume.".into());
        }
        offset = bytes;
    }
    cancelled(cancel)?;
    if !verify(&partial, file)? {
        let _ = fs::remove_file(&partial);
        return Err(format!(
            "Integrity check failed for {}. Retry to download a fresh copy.",
            file.path
        ));
    }
    if target.exists() {
        fs::remove_file(&target).map_err(err)?;
    }
    fs::rename(partial, &target).map_err(err)?;
    progress(file.size);
    Ok(target)
}
fn run_download(
    root: &Path,
    plan: &Plan,
    cancel: &AtomicBool,
    client: &Client,
    hub: &str,
    mut progress: impl FnMut(u64, &str),
) -> Result<(), String> {
    let models = checked_dir(root, "models")?;
    let ready = models.join(&plan.id);
    if ready.exists() {
        return Err(
            "This model revision is already downloaded. Remove it before downloading again.".into(),
        );
    }
    let staging_root = checked_dir(root, "staging")?;
    let staging = staging_root.join(&plan.id);
    if staging.exists() {
        fs::remove_dir_all(&staging).map_err(err)?;
    }
    fs::create_dir_all(&staging).map_err(err)?;
    let mut complete = 0;
    for file in &plan.files {
        cancelled(cancel)?;
        let url = format!(
            "{hub}/{}/resolve/{}/{}",
            plan.repo_id, plan.revision, file.path
        );
        let blob = download_file(client, &url, root, file, cancel, |n| {
            progress(complete + n, &file.path)
        })?;
        let target = staging.join(&file.path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(err)?;
        }
        fs::hard_link(&blob, &target)
            .or_else(|_| fs::copy(&blob, &target).map(|_| ()))
            .map_err(err)?;
        complete += file.size;
    }
    cancelled(cancel)?;
    write_json(&staging.join(RECEIPT), plan)?;
    fs::rename(staging, ready).map_err(err)
}
pub fn installed(root: &Path) -> Result<Vec<Value>, String> {
    let dir = root.join("models");
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut result = vec![];
    for entry in fs::read_dir(dir).map_err(err)? {
        let entry = entry.map_err(err)?;
        if !entry.file_type().map_err(err)?.is_dir() {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path().join(RECEIPT)) else {
            continue;
        };
        let Ok(plan) = serde_json::from_slice::<Plan>(&bytes) else {
            continue;
        };
        if validate_plan(&plan).is_err() || entry.file_name().to_str() != Some(plan.id.as_str()) {
            continue;
        }
        let intact = plan.files.iter().all(|f| {
            safe_file(&f.path)
                && fs::metadata(entry.path().join(&f.path))
                    .is_ok_and(|m| m.is_file() && m.len() == f.size)
        });
        result.push(json!({"id":plan.id,"packageId":plan.package_id,"name":plan.repo_id,"repoId":plan.repo_id,
            "revision":plan.revision,"policyType":plan.policy_type,"totalBytes":plan.total_bytes,
            "model_path":entry.path(),"status":if intact {"downloaded"} else {"damaged"},
            "compatibility":"requires_robot_check","inputFeatures":plan.input_features,"outputFeatures":plan.output_features}));
    }
    result.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(result)
}
fn stored_status(root: &Path) -> DownloadStatus {
    let mut status: DownloadStatus = fs::read(root.join("download.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    if status.running {
        status.running = false;
        status.status = "interrupted".into();
        status.error = Some("The app closed during download. Retry to resume.".into());
    }
    status
}
fn start(app: tauri::AppHandle, plan: Plan) -> Result<(), String> {
    validate_plan(&plan)?;
    super::driver(&plan.package_id)?;
    let root = super::model_root(&app)?;
    let storage = storage_lock(&root)?;
    checked_dir(&root, "models")?;
    let mut control = job();
    if control.status.running {
        return Err("Another model download is already running.".into());
    }
    if root.join("models").join(&plan.id).exists() {
        return Err("This model revision is already downloaded.".into());
    }
    let remaining: u64 = plan
        .files
        .iter()
        .map(|f| {
            let path = root
                .join("blobs")
                .join(format!("{}-{}", f.algorithm, f.hash));
            if fs::metadata(path).is_ok_and(|m| m.len() == f.size) {
                0
            } else {
                f.size
            }
        })
        .sum();
    let available = fs2::available_space(&root).map_err(err)?;
    // Reserve enough for a copy fallback on filesystems without hard links.
    if available
        < remaining
            .saturating_mul(2)
            .saturating_add(100 * 1024 * 1024)
    {
        return Err("Not enough free disk space for this model and installation staging. Free space and retry.".into());
    }
    let status = DownloadStatus {
        running: true,
        status: "downloading".into(),
        model_id: Some(plan.id.clone()),
        repo_id: Some(plan.repo_id.clone()),
        total_bytes: plan.total_bytes,
        plan: Some(plan.clone()),
        ..Default::default()
    };
    write_json(&root.join("download.json"), &status)?;
    control.status = status;
    control.cancel = Arc::new(AtomicBool::new(false));
    let cancel = control.cancel.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _storage = storage;
        let result = http_client().and_then(|client| {
            run_download(&root, &plan, &cancel, &client, HUB, |n, file| {
                let mut control = job();
                control.status.downloaded_bytes = n;
                control.status.current_file = Some(file.into());
            })
        });
        let mut control = job();
        control.status.running = false;
        control.status.status = if result.is_ok() {
            "completed"
        } else if cancel.load(Ordering::SeqCst) {
            "cancelled"
        } else {
            "error"
        }
        .into();
        control.status.error = result.err();
        if control.status.status == "completed" {
            control.status.downloaded_bytes = plan.total_bytes;
        }
        let _ = write_json(&root.join("download.json"), &control.status);
    });
    Ok(())
}
#[tauri::command]
pub fn download_package_model(app: tauri::AppHandle, plan_id: String) -> Result<(), String> {
    let plan = PLANS
        .get_or_init(Default::default)
        .lock()
        .map_err(err)?
        .get(&plan_id)
        .cloned()
        .ok_or("Review this model before downloading.")?;
    if chrono::Utc::now().timestamp() - plan.created_at > 1800 {
        return Err("This download review expired. Review the model again.".into());
    }
    start(app, plan)
}
#[tauri::command]
pub fn package_download_status(app: tauri::AppHandle) -> Result<DownloadStatus, String> {
    let mut status = job().status.clone();
    if status.status.is_empty() {
        status = stored_status(&super::model_root(&app)?);
    }
    status.plan = None;
    Ok(status)
}
#[tauri::command]
pub fn cancel_package_download() -> Result<(), String> {
    let mut control = job();
    if !control.status.running {
        return Err("No model download is running.".into());
    }
    control.cancel.store(true, Ordering::SeqCst);
    control.status.status = "cancelling".into();
    Ok(())
}
#[tauri::command]
pub fn retry_package_download(app: tauri::AppHandle) -> Result<(), String> {
    let root = super::model_root(&app)?;
    let control = job();
    if control.status.running {
        return Err("Another model download is already running.".into());
    }
    let status = if control.status.status.is_empty() {
        stored_status(&root)
    } else {
        control.status.clone()
    };
    drop(control);
    if !matches!(
        status.status.as_str(),
        "error" | "cancelled" | "interrupted"
    ) {
        return Err("There is no interrupted download to retry.".into());
    }
    start(
        app,
        status
            .plan
            .ok_or("Review the model again before downloading.")?,
    )
}
#[tauri::command]
pub async fn remove_package_model(app: tauri::AppHandle, model_id: String) -> Result<(), String> {
    if !hex_digest(&model_id, 64) {
        return Err("Invalid model ID.".into());
    }
    let maintenance = crate::workspace::execution::package_maintenance()?;
    let root = super::model_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _maintenance = maintenance;
        remove_at(&root, &model_id)
    })
    .await
    .map_err(err)?
}
fn remove_at(root: &Path, model_id: &str) -> Result<(), String> {
    let _storage = storage_lock(root)?;
    let mut control = job();
    if control.status.running {
        return Err("Wait for the model download to finish before removing content.".into());
    }
    let models = checked_dir(root, "models")?;
    let target = models.join(&model_id);
    if !target.is_dir()
        || fs::symlink_metadata(&target)
            .map_err(err)?
            .file_type()
            .is_symlink()
    {
        return Err("Model is not installed.".into());
    }
    fs::remove_dir_all(target).map_err(err)?;
    let mut referenced = HashSet::new();
    for entry in fs::read_dir(&models).map_err(err)? {
        let entry = entry.map_err(err)?;
        if let Ok(bytes) = fs::read(entry.path().join(RECEIPT)) {
            if let Ok(plan) = serde_json::from_slice::<Plan>(&bytes) {
                for f in plan.files {
                    referenced.insert(format!("{}-{}", f.algorithm, f.hash));
                }
            }
        }
    }
    if let Ok(blobs) = fs::read_dir(root.join("blobs")) {
        for entry in blobs.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.ends_with(".part") && !referenced.contains(&name) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    if control.status.model_id.as_deref() == Some(model_id)
        || stored_status(root).model_id.as_deref() == Some(model_id)
    {
        control.status = DownloadStatus::default();
        let _ = fs::remove_file(root.join("download.json"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::TcpListener, thread};
    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let p =
                std::env::temp_dir().join(format!("sourccey-model-test-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> (Plan, HashMap<String, Vec<u8>>) {
        let config = json!({"type":"act","input_features":{"observation.state":{"shape":[14]}},"output_features":{"action":{"shape":[14]}}});
        let config_bytes = serde_json::to_vec(&config).unwrap();
        let weights = b"test-policy-weights-only".to_vec();
        let mut git = sha1::Sha1::new();
        git.update(format!("blob {}\0", config_bytes.len()));
        git.update(&config_bytes);
        let metadata = json!({"sha":"a".repeat(40),"cardData":{"license":"apache-2.0"},"siblings":[
            {"rfilename":"config.json","size":config_bytes.len(),"blobId":format!("{:x}",git.finalize())},
            {"rfilename":"model.safetensors","size":weights.len(),"lfs":{"sha256":format!("{:x}",Sha256::digest(&weights))}},
            {"rfilename":"unsafe.py"},{"rfilename":"pytorch_model.bin"},{"rfilename":"../escape.json"}
        ]});
        let plan = make_plan("test/policy", &metadata, &config).unwrap();
        let files = HashMap::from([
            ("config.json".into(), config_bytes),
            ("model.safetensors".into(), weights),
        ]);
        (plan, files)
    }
    struct Server {
        url: String,
        stop: Arc<AtomicBool>,
        requests: Arc<Mutex<Vec<String>>>,
        thread: Option<thread::JoinHandle<()>>,
    }
    impl Server {
        fn new(files: HashMap<String, Vec<u8>>, invalid_range: bool) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            listener.set_nonblocking(true).unwrap();
            let stop = Arc::new(AtomicBool::new(false));
            let end = stop.clone();
            let requests = Arc::new(Mutex::new(vec![]));
            let log = requests.clone();
            let thread = thread::spawn(move || {
                while !end.load(Ordering::SeqCst) {
                    let (mut socket, _) = match listener.accept() {
                        Ok(v) => v,
                        Err(_) => {
                            thread::sleep(Duration::from_millis(5));
                            continue;
                        }
                    };
                    socket
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let mut bytes = vec![];
                    let mut b = [0; 1];
                    while socket.read(&mut b).unwrap_or(0) > 0 {
                        bytes.push(b[0]);
                        if bytes.ends_with(b"\r\n\r\n") {
                            break;
                        }
                    }
                    let request = String::from_utf8_lossy(&bytes).to_string();
                    log.lock().unwrap().push(request.clone());
                    let path = request.split_whitespace().nth(1).unwrap_or("");
                    let name = path.rsplit('/').next().unwrap_or("");
                    let data = files.get(name).unwrap();
                    let range = request
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("range: bytes=")
                                .map(str::to_owned)
                        })
                        .unwrap();
                    let (start, end) = range.split_once('-').unwrap();
                    let start = start.trim().parse::<usize>().unwrap();
                    let finish = end.trim().parse::<usize>().unwrap().min(data.len() - 1);
                    let body = &data[start..=finish];
                    let header = format!("HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n", body.len(), if invalid_range {start+1} else {start}, finish, data.len());
                    let _ = socket.write_all(header.as_bytes());
                    let _ = socket.write_all(body);
                }
            });
            Self {
                url,
                stop,
                requests,
                thread: Some(thread),
            }
        }
    }
    impl Drop for Server {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            self.thread.take().unwrap().join().unwrap();
        }
    }
    fn client() -> Client {
        Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap()
    }

    #[test]
    fn policy_metadata_rejects_unsafe_and_unverifiable_downloads() {
        let (plan, _) = fixture();
        assert_eq!(plan.files.len(), 2);
        assert!(validate_plan(&plan).is_ok());
        for path in [
            "../escape.json",
            "/tmp/a.json",
            "a\\b.json",
            "a:b.json",
            "CON.json",
            "com1.json",
            "bad./a.json",
            "a.py",
            "weights.bin",
        ] {
            assert!(!safe_file(path), "{path}");
        }
        for repo in [
            "../model",
            "https://bad/model",
            "a/b/c",
            "a/%2f",
            "a/..",
            "a/b?x",
        ] {
            assert!(!valid_repo(repo));
        }
        let mut unsafe_plan = plan.clone();
        unsafe_plan.files[0].path = "../escape.json".into();
        assert!(validate_plan(&unsafe_plan).is_err());
        let mut bad = plan.clone();
        bad.files[0].hash = "bad".into();
        assert!(validate_plan(&bad).is_err());
        let mut bad = plan;
        bad.id = "a".repeat(64);
        assert!(validate_plan(&bad).is_err());
        assert!(make_plan(
            "test/model",
            &json!({"sha":"main","siblings":[]}),
            &json!({})
        )
        .is_err());
    }
    #[test]
    fn downloads_verified_snapshot_and_reuses_cache_without_network() {
        let root = Temp::new();
        let (plan, files) = fixture();
        let server = Server::new(files, false);
        run_download(
            &root.0,
            &plan,
            &AtomicBool::new(false),
            &client(),
            &server.url,
            |_, _| {},
        )
        .unwrap();
        let models = installed(&root.0).unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0]["status"], "downloaded");
        assert_eq!(server.requests.lock().unwrap().len(), 2);
        assert!(resolve_managed(&root.0, &plan.id).unwrap().is_some());
        fs::remove_dir_all(root.0.join("models").join(&plan.id)).unwrap();
        run_download(
            &root.0,
            &plan,
            &AtomicBool::new(false),
            &client(),
            "http://127.0.0.1:1",
            |_, _| {},
        )
        .unwrap();
        assert_eq!(server.requests.lock().unwrap().len(), 2);
        assert!(run_download(
            &root.0,
            &plan,
            &AtomicBool::new(false),
            &client(),
            &server.url,
            |_, _| {}
        )
        .is_err());
    }
    #[test]
    fn resumes_partial_files_and_rejects_incorrect_ranges() {
        let root = Temp::new();
        let (plan, files) = fixture();
        let file = &plan.files[1];
        let body = files[&file.path].clone();
        let blobs = checked_dir(&root.0, "blobs").unwrap();
        let partial = blobs.join(format!("{}-{}.part", file.algorithm, file.hash));
        fs::write(&partial, &body[..4]).unwrap();
        let bad = Server::new(files.clone(), true);
        assert!(download_file(
            &client(),
            &format!("{}/model.safetensors", bad.url),
            &root.0,
            file,
            &AtomicBool::new(false),
            |_| {}
        )
        .unwrap_err()
        .contains("range"));
        assert_eq!(fs::metadata(&partial).unwrap().len(), 4);
        let good = Server::new(files, false);
        let target = download_file(
            &client(),
            &format!("{}/model.safetensors", good.url),
            &root.0,
            file,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        assert_eq!(fs::read(target).unwrap(), body);
        assert!(good.requests.lock().unwrap()[0].contains("bytes=4-"));
    }
    #[test]
    fn cancellation_and_checksum_failure_never_publish_a_model() {
        let root = Temp::new();
        let (plan, mut files) = fixture();
        assert!(run_download(
            &root.0,
            &plan,
            &AtomicBool::new(true),
            &client(),
            "http://127.0.0.1:1",
            |_, _| {}
        )
        .is_err());
        assert!(installed(&root.0).unwrap().is_empty());
        files.get_mut("model.safetensors").unwrap()[0] = b'X';
        let server = Server::new(files, false);
        assert!(run_download(
            &root.0,
            &plan,
            &AtomicBool::new(false),
            &client(),
            &server.url,
            |_, _| {}
        )
        .unwrap_err()
        .contains("Integrity"));
        assert!(installed(&root.0).unwrap().is_empty());
        assert!(!root.0.join("models").join(&plan.id).exists());
    }
    #[test]
    fn cancellation_keeps_partial_content_for_retry() {
        let root = Temp::new();
        let (plan, files) = fixture();
        let server = Server::new(files, false);
        let cancel = AtomicBool::new(false);
        let result = run_download(&root.0, &plan, &cancel, &client(), &server.url, |n, _| {
            if n > 0 {
                cancel.store(true, Ordering::SeqCst);
            }
        });
        assert!(result.is_err());
        assert!(installed(&root.0).unwrap().is_empty());
        run_download(
            &root.0,
            &plan,
            &AtomicBool::new(false),
            &client(),
            &server.url,
            |_, _| {},
        )
        .unwrap();
        assert_eq!(installed(&root.0).unwrap().len(), 1);
    }
    #[test]
    fn damaged_models_are_detected_and_blocked_at_execution() {
        let root = Temp::new();
        let (plan, files) = fixture();
        let server = Server::new(files, false);
        run_download(
            &root.0,
            &plan,
            &AtomicBool::new(false),
            &client(),
            &server.url,
            |_, _| {},
        )
        .unwrap();
        let model = root.0.join("models").join(&plan.id);
        let path = model.join("model.safetensors");
        let original = fs::read(&path).unwrap();
        fs::write(&path, vec![b'X'; original.len()]).unwrap();
        assert!(resolve_managed(&root.0, model.to_str().unwrap())
            .unwrap_err()
            .contains("integrity"));
        fs::remove_file(path).unwrap();
        assert_eq!(installed(&root.0).unwrap()[0]["status"], "damaged");
        assert!(resolve_managed(&root.0, "other/model").unwrap().is_none());
    }
    #[test]
    fn interrupted_status_survives_restart_with_pinned_plan() {
        let root = Temp::new();
        let (plan, _) = fixture();
        let status = DownloadStatus {
            running: true,
            status: "downloading".into(),
            plan: Some(plan.clone()),
            ..Default::default()
        };
        write_json(&root.0.join("download.json"), &status).unwrap();
        let restored = stored_status(&root.0);
        assert!(!restored.running);
        assert_eq!(restored.status, "interrupted");
        assert_eq!(restored.plan.unwrap().revision, plan.revision);
    }
    #[test]
    fn removal_preserves_shared_content_and_serializes_other_windows() {
        let root = Temp::new();
        let (plan, files) = fixture();
        let server = Server::new(files, false);
        run_download(
            &root.0,
            &plan,
            &AtomicBool::new(false),
            &client(),
            &server.url,
            |_, _| {},
        )
        .unwrap();
        let mut other = plan.clone();
        other.revision = "b".repeat(40);
        other.id = format!(
            "{:x}",
            Sha256::digest(format!("lerobot:{}@{}", other.repo_id, other.revision))
        );
        run_download(
            &root.0,
            &other,
            &AtomicBool::new(false),
            &client(),
            "http://127.0.0.1:1",
            |_, _| {},
        )
        .unwrap();
        let lock = storage_lock(&root.0).unwrap();
        assert!(remove_at(&root.0, &plan.id)
            .unwrap_err()
            .contains("Another Sourccey"));
        assert_eq!(installed(&root.0).unwrap().len(), 2);
        drop(lock);
        remove_at(&root.0, &plan.id).unwrap();
        assert_eq!(installed(&root.0).unwrap().len(), 1);
        assert!(resolve_managed(&root.0, &other.id).unwrap().is_some());
        assert_eq!(fs::read_dir(root.0.join("blobs")).unwrap().count(), 2);
        remove_at(&root.0, &other.id).unwrap();
        assert!(installed(&root.0).unwrap().is_empty());
        assert_eq!(fs::read_dir(root.0.join("blobs")).unwrap().count(), 0);
    }
    #[cfg(unix)]
    #[test]
    fn rejects_linked_storage_and_model_blobs() {
        let root = Temp::new();
        let outside = Temp::new();
        std::os::unix::fs::symlink(&outside.0, root.0.join("blobs")).unwrap();
        assert!(checked_dir(&root.0, "blobs").is_err());
        let (plan, _) = fixture();
        let file = outside.0.join("a");
        fs::write(&file, []).unwrap();
        let link = outside.0.join("link");
        std::os::unix::fs::symlink(file, &link).unwrap();
        assert!(verify(&link, &plan.files[0]).is_err());
    }
}

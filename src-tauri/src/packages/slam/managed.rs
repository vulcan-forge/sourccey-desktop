//! Windows Studio package. The app pins both the downloaded archive and
//! the installed executable. No user-selected file is executed directly.
use super::*;
use std::{fs, io::Read, path::Path, process::Stdio};
use tauri_plugin_dialog::DialogExt;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdout},
    time::timeout,
};

const PIN: &str = include_str!("../../../../packages/slam/windows-x64.json");
const SUPPORTED: bool = cfg!(all(target_os = "windows", target_arch = "x86_64"));
const EXE: &str = "sourccey-slam.exe";
const DAMAGED: &str = "SLAM package failed verification. Use the matching Studio release.";
const UNAVAILABLE: &str = "SLAM stopped responding. Stop SLAM and start it again.";
const BUSY: &str = "Another SLAM package action is in progress.";
const NO_LINK: &str = "The robot connection changed. Select the robot and start mapping again.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Release {
    version: String,
    tag: Option<String>,
    bytes: u64,
    archive_sha256: String,
    executable_sha256: String,
}
fn release() -> Release {
    serde_json::from_str(PIN).expect("bundled SLAM release descriptor")
}
fn url(r: &Release) -> Option<String> {
    let tag = r.tag.as_ref()?;
    if tag.is_empty()
        || !tag
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-_".contains(&c))
    {
        return None;
    }
    Some(format!("https://github.com/vulcan-forge/sourccey-slam/releases/download/{tag}/sourccey-slam-{}-windows-x64.zip",r.version))
}
fn dir(root: &Path) -> PathBuf {
    root.join("slam-runtime")
}
fn sha(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn verify(root: &Path, r: &Release) -> Result<PathBuf, String> {
    let path = dir(root).join(EXE);
    if dir(root).is_symlink()
        || path.is_symlink()
        || !fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() < 32 * 1024 * 1024)
        || fs::read_dir(dir(root)).map_err(|_| DAMAGED)?.count() != 2
        || !dir(root).join("THREE-LICENSE.txt").is_file()
        || sha(&fs::read(&path).map_err(|_| DAMAGED)?) != r.executable_sha256
    {
        return Err(DAMAGED.into());
    }
    Ok(path)
}
fn remove(root: &Path) -> Result<(), String> {
    let path = dir(root);
    if path.is_symlink() {
        return Err(DAMAGED.into());
    }
    // Leave every session, imported archive and external service untouched.
    if path.exists() {
        for name in [EXE, "THREE-LICENSE.txt"] {
            let file = path.join(name);
            if file.is_file() {
                fs::remove_file(file).map_err(|_| "Close SLAM before removing the package.")?;
            }
        }
        fs::remove_dir(path).map_err(|_| "Unexpected files in the SLAM runtime directory.")?;
    }
    Ok(())
}
fn install(root: &Path, r: &Release, data: &[u8]) -> Result<(), String> {
    if data.len() as u64 != r.bytes || sha(data) != r.archive_sha256 {
        return Err(DAMAGED.into());
    }
    let io = "Could not install SLAM. Check disk space and permissions.";
    fs::create_dir_all(root).map_err(|_| io)?;
    let stage = tempfile::tempdir_in(root).map_err(|_| io)?;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(data)).map_err(|_| DAMAGED)?;
    if archive.len() != 2 {
        return Err(DAMAGED.into());
    }
    for name in [EXE, "THREE-LICENSE.txt"] {
        let mut entry = archive.by_name(name).map_err(|_| DAMAGED)?;
        if entry.size() > 32 * 1024 * 1024 {
            return Err(DAMAGED.into());
        }
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).map_err(|_| DAMAGED)?;
        if name == EXE && sha(&bytes) != r.executable_sha256 {
            return Err(DAMAGED.into());
        }
        fs::write(stage.path().join(name), bytes).map_err(|_| io)?;
    }
    if dir(root).exists() {
        remove(root)?;
    }
    fs::rename(stage.path(), dir(root)).map_err(|_| io)?;
    Ok(())
}
fn fetch(r: &Release) -> Result<Vec<u8>, String> {
    let url = url(r).ok_or("Use Install from file until a release is published.")?;
    let failed = "Could not download the pinned SLAM package. Retry or install from file.";
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| failed)?;
    let mut bytes = vec![];
    client
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|_| failed)?
        .take(r.bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| failed)?;
    Ok(bytes)
}

struct Service {
    child: Child,
    output: BufReader<ChildStdout>,
    port: u16,
    epoch: String,
    robot: Option<String>,
    address: Option<String>,
    last: i64,
}
static OWNED: tokio::sync::Mutex<Option<Service>> = tokio::sync::Mutex::const_new(None);
static INSTANCE: Mutex<Option<(u16, String)>> = Mutex::new(None);
pub(super) fn instance() -> Option<(u16, String)> {
    INSTANCE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}
fn mark(value: Option<(u16, String)>) {
    *INSTANCE.lock().unwrap_or_else(|e| e.into_inner()) = value;
}
pub(crate) fn describe(root: &Path) -> Value {
    let r = release();
    json!({"supported":SUPPORTED,"installed":dir(root).join(EXE).is_file(),"version":r.version,
           "download":url(&r).is_some(),"bytes":r.bytes,"running":instance().is_some()})
}
fn clean(slot: &mut Option<Service>) {
    if slot
        .as_mut()
        .is_some_and(|s| !matches!(s.child.try_wait(), Ok(None)))
    {
        mark(None);
        *slot = None;
    }
}
pub(super) async fn reap() {
    if let Ok(mut slot) = OWNED.try_lock() {
        clean(&mut slot);
    }
}
async fn line(input: &mut BufReader<ChildStdout>) -> Result<Value, String> {
    let mut data = String::new();
    if input
        .take(1024)
        .read_line(&mut data)
        .await
        .map_err(|_| UNAVAILABLE)?
        == 0
        || !data.ends_with('\n')
    {
        return Err(UNAVAILABLE.into());
    }
    serde_json::from_str(&data).map_err(|_| UNAVAILABLE.into())
}
async fn launch(root: &Path, pair: Option<(String, String)>) -> Result<Service, String> {
    let r = release();
    let exe = verify(root, &r)?;
    let session = match &pair {
        Some((id, ip)) => sha(format!("{id}\0{ip}").as_bytes()),
        None => "viewer".to_owned(),
    };
    let maps = root.join("slam-maps").join(session);
    fs::create_dir_all(&maps).map_err(|_| "Cannot create local map directory.")?;
    let mut cmd = tokio::process::Command::new(exe);
    crate::utils::windows_process::configure_tokio_command(&mut cmd);
    let mut child = cmd
        .current_dir(dir(root))
        .args(["--studio", "--port", "0", "--session"])
        .arg(maps)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "Could not launch the SLAM runtime.")?;
    let mut output = BufReader::new(child.stdout.take().ok_or(UNAVAILABLE)?);
    let hello = timeout(Duration::from_secs(12), line(&mut output))
        .await
        .map_err(|_| UNAVAILABLE)??;
    let port = hello["port"]
        .as_u64()
        .filter(|p| (1024..=65535).contains(p))
        .ok_or(UNAVAILABLE)? as u16;
    let epoch = hello["epoch"].as_str().ok_or(UNAVAILABLE)?.to_owned();
    if hello["protocol"] != 1
        || hello["version"] != r.version
        || query(port).await?["serviceEpoch"] != epoch
    {
        return Err(UNAVAILABLE.into());
    }
    let (robot, address) = pair.unzip();
    Ok(Service {
        child,
        output,
        port,
        epoch,
        robot,
        address,
        last: 0,
    })
}
impl Service {
    async fn stop(&mut self) -> Result<(), String> {
        drop(self.child.stdin.take());
        let status = timeout(Duration::from_secs(10), self.child.wait())
            .await
            .map_err(|_| "SLAM is still saving. Check again before removing it.")?
            .map_err(|_| UNAVAILABLE)?;
        if !status.success() {
            return Err("SLAM exited without confirming a map save.".into());
        }
        Ok(())
    }
    async fn push(&mut self, packet: Value) -> Result<Value, String> {
        let stamp = packet["time_ms"].as_i64().ok_or(NO_LINK)?;
        if stamp <= self.last {
            return Ok(json!({"accepted":false,"duplicate":true}));
        }
        let request = format!("{packet}\n");
        if request.len() > 256000 {
            return Err("LiDAR scan too large.".into());
        }
        self.child
            .stdin
            .as_mut()
            .ok_or(UNAVAILABLE)?
            .write_all(request.as_bytes())
            .await
            .map_err(|_| UNAVAILABLE)?;
        let result = line(&mut self.output).await?;
        if result["accepted"] == true {
            self.last = stamp;
        }
        Ok(result)
    }
}
pub async fn shutdown() -> Result<(), String> {
    stop_instance(None).await
}
pub async fn stop_instance(key: Option<&str>) -> Result<(), String> {
    let mut slot = OWNED.lock().await;
    if key.is_some_and(|id| slot.as_ref().is_none_or(|s| s.epoch != id)) {
        return Ok(());
    }
    if let Some(s) = slot.as_mut() {
        s.stop().await?;
    }
    mark(None);
    *slot = None;
    Ok(())
}
pub(super) async fn external_lock() -> Result<impl Drop, String> {
    let mut guard = OWNED.try_lock().map_err(|_| BUSY)?;
    clean(&mut guard);
    if guard.is_some() {
        return Err("Stop Studio’s SLAM service before switching connections.".into());
    }
    Ok(guard)
}
fn identity(snapshot: &Value, robot: &str, epoch: &str) -> Result<String, String> {
    let c = &snapshot["connection"];
    let address = c["ipAddress"]
        .as_str()
        .and_then(|ip| ip.parse::<std::net::Ipv4Addr>().ok())
        .filter(|ip| ip.is_private())
        .ok_or(NO_LINK)?
        .to_string();
    if robot.is_empty()
        || epoch.is_empty()
        || snapshot["robotId"] != robot
        || snapshot["executionTransport"] != true
        || c["linkEpoch"] != epoch
        || c["status"] != "connected"
        || snapshot["reportedRobot"]["ipAddress"] != address
    {
        return Err(NO_LINK.into());
    }
    Ok(address)
}
fn packet(c: &Value, address: &str, now: i64) -> Result<Option<Value>, String> {
    let l = &c["observation"]["telemetry"]["lidar"];
    let scan = &l["scan"];
    let Some(stamp) = scan["timestamp_ns"]
        .as_i64()
        .filter(|v| *v > 0)
        .map(|v| v / 1_000_000)
    else {
        return Ok(None);
    };
    let fresh = |v: &Value| v.as_f64().is_some_and(|a| (0.0..0.45).contains(&a));
    if !fresh(&c["observationAgeSeconds"])
        || c["observationsFresh"] == false
        || l["healthy"] != true
        || !fresh(&l["age_s"])
    {
        return Ok(None);
    }
    let Some(rays) = scan["points"]
        .as_array()
        .filter(|r| (8..=4096).contains(&r.len()))
    else {
        return Ok(None);
    };
    let points: Vec<_> = rays
        .iter()
        .filter_map(|p| {
            let angle = p[0].as_f64()?;
            let range = p[1].as_f64()?;
            (angle.abs() <= 360. && (0.0..=100.).contains(&range)).then_some([angle, range])
        })
        .collect();
    if points.len() < 8 {
        return Ok(None);
    }
    // Keep relative clocks receipt-only. Never relabel delayed epoch data as current.
    let mut value = json!({"source":format!("studio/{address}"),"time_ms":stamp,"points":points,
        "health":{"lidar_age_s":l["age_s"],"observation_age_s":c["observationAgeSeconds"]}});
    if stamp >= 1_000_000_000_000 {
        if !(-100..1000).contains(&(now - stamp)) {
            return Err("Check robot and PC clock synchronization.".into());
        }
        value["clock"] = json!("unix_ms");
    }
    Ok(Some(value))
}

pub async fn manage(
    app: AppHandle,
    action: &str,
    robot: Option<String>,
    address: Option<String>,
) -> Result<Value, String> {
    if !SUPPORTED {
        return Err(
            "The Studio package requires Windows x64. Use a local SLAM service instead.".into(),
        );
    }
    let root = crate::packages::model_root(&app)?;
    let mut slot = OWNED.try_lock().map_err(|_| BUSY)?;
    clean(&mut slot);
    if slot.is_some() {
        return Err("Stop the managed SLAM service first.".into());
    }
    match action {
        "start" => {
            if configured().is_some() {
                return Err("Disconnect the existing SLAM service first.".into());
            }
            let pair = robot.zip(address);
            let s = launch(&root, pair).await?;
            mark(Some((s.port, s.epoch.clone())));
            let result = json!({"status":"connected","port":s.port,"instance":s.epoch});
            *slot = Some(s);
            return Ok(result);
        }
        "import" | "download" | "remove" => {
            let op = action.to_owned();
            let root = root.clone();
            tokio::task::spawn_blocking(move || {
                if op == "remove" {
                    return remove(&root);
                }
                let r = release();
                let data = if op == "import" {
                    let file = app
                        .dialog()
                        .file()
                        .add_filter("Sourccey SLAM", &["zip"])
                        .blocking_pick_file()
                        .ok_or("Installation cancelled.")?
                        .into_path()
                        .map_err(|_| DAMAGED)?;
                    let mut bytes = Vec::new();
                    let input =
                        fs::File::open(file).map_err(|_| "Could not open the SLAM archive.")?;
                    if !input
                        .metadata()
                        .is_ok_and(|m| m.is_file() && m.len() == r.bytes)
                    {
                        return Err(DAMAGED.into());
                    }
                    input
                        .take(r.bytes + 1)
                        .read_to_end(&mut bytes)
                        .map_err(|_| DAMAGED)?;
                    bytes
                } else {
                    fetch(&r)?
                };
                install(&root, &r, &data)
            })
            .await
            .map_err(|_| "SLAM installer interrupted.")??;
        }
        _ => return Err("Unsupported SLAM action.".into()),
    }
    Ok(describe(&root))
}
pub async fn submit(
    snapshot: &Value,
    id: &str,
    link: &str,
    instance_id: &str,
) -> Result<Value, String> {
    let ip = identity(snapshot, id, link)?;
    let mut slot = OWNED.try_lock().map_err(|_| BUSY)?;
    let service = slot
        .as_mut()
        .filter(|s| {
            s.epoch == instance_id
                && s.robot.as_deref() == Some(id)
                && s.address.as_ref() == Some(&ip)
        })
        .ok_or(NO_LINK)?;
    let Some(input) = packet(
        &snapshot["connection"],
        &ip,
        chrono::Utc::now().timestamp_millis(),
    )?
    else {
        return Ok(json!({"waiting":true}));
    };
    match timeout(Duration::from_secs(2), service.push(input)).await {
        Ok(Ok(result)) => Ok(result),
        _ => {
            drop(service.child.stdin.take());
            Err(UNAVAILABLE.into())
        }
    }
}
pub fn address(snapshot: &Value, id: &str, link: &str) -> Result<String, String> {
    identity(snapshot, id, link)
}

#[cfg(test)]
mod tests {
    use super::*;
    const IP: &str = "192.168.1.20";
    fn sample(stamp: i64) -> Value {
        let points: Vec<_> = (0..360)
            .map(|i| {
                let t = (i as f64).to_radians();
                [i as f64, (2.0 / t.cos().abs()).min(3.0 / t.sin().abs())]
            })
            .collect();
        json!({"robotId":"one","executionTransport":true,"reportedRobot":{"ipAddress":IP},"connection":{
            "ipAddress":IP,"status":"connected","linkEpoch":"first","observationAgeSeconds":0.02,
            "observation":{"telemetry":{"lidar":{"healthy":true,"age_s":0.01,"scan":{"points":points,"timestamp_ns":stamp*1000000}},"cameras":["private"]}}}})
    }
    #[test]
    fn scan_identity_age_and_allowlist() {
        let now = chrono::Utc::now().timestamp_millis();
        let mut v = sample(now);
        assert_eq!(identity(&v, "one", "first").unwrap(), IP);
        assert!(identity(&v, "two", "first").is_err());
        assert!(identity(&v, "one", "other").is_err());
        let c = &mut v["connection"];
        let p = packet(c, IP, now).unwrap().unwrap();
        assert_eq!(p["clock"], "unix_ms");
        assert!(!p.to_string().contains("private"));
        assert!(packet(c, IP, now + 4000).is_err());
        c["observationAgeSeconds"] = json!(3);
        assert!(packet(c, IP, now).unwrap().is_none());
        c["observationAgeSeconds"] = json!(0.1);
        c["observation"]["telemetry"]["lidar"]["healthy"] = json!(false);
        assert!(packet(c, IP, now).unwrap().is_none());
        assert!(packet(&sample(5000)["connection"], IP, now)
            .unwrap()
            .unwrap()
            .get("clock")
            .is_none());
        assert!(install(Path::new("unused"), &release(), b"invalid").is_err());
    }

    #[tokio::test]
    #[ignore = "requires the pinned Windows archive in VULCAN_SLAM_TEST_ZIP"]
    async fn managed_slam_smoke() {
        let data = fs::read(std::env::var_os("VULCAN_SLAM_TEST_ZIP").unwrap()).unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        install(root, &release(), &data).unwrap();
        let pair = Some(("one".to_string(), IP.to_string()));
        let mut s = launch(root, pair.clone()).await.unwrap();
        let port = s.port;
        mark(Some((port, s.epoch.clone())));
        assert!(query(port).await.unwrap()["usablePose"].is_null());
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let host = format!("http://127.0.0.1:{port}");
        assert!(client
            .get(format!("{host}/"))
            .send()
            .await
            .unwrap()
            .status()
            .is_success());
        for path in ["manual", "go/start", "scan"] {
            assert_eq!(
                client
                    .post(format!("{host}/api/{path}"))
                    .send()
                    .await
                    .unwrap()
                    .status()
                    .as_u16(),
                404
            );
        }
        for _ in 0..5 {
            let now = chrono::Utc::now().timestamp_millis();
            let p = packet(&sample(now)["connection"], IP, now)
                .unwrap()
                .unwrap();
            let result = s.push(p.clone()).await.unwrap();
            assert_eq!(result["accepted"], true);
            assert_eq!(s.push(p).await.unwrap()["duplicate"], true);
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
        let status = read_tool(&json!({})).await.unwrap();
        println!(
            "Simulator tracking {} revision {} basis {}",
            status["tracking"], status["revision"], status["age_basis"]
        );
        assert_eq!(status["sourceRobotAddress"], IP);
        assert_eq!(status["tracking"], "tracking");
        assert!(status["usablePose"].is_object());
        // Revision is a per-process dirty counter. Compare persistent geometry instead.
        let before: Value = client
            .get(format!("{host}/api/map"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(!before["frames"].as_array().unwrap().is_empty());
        s.stop().await.unwrap();
        mark(None);
        remove(root).unwrap();
        install(root, &release(), &data).unwrap();
        let mut second = launch(root, pair).await.unwrap();
        let restored = query(second.port).await.unwrap();
        assert!(restored["usablePose"].is_null());
        let after: Value = client
            .get(format!("http://127.0.0.1:{}/api/map", second.port))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(before["frames"], after["frames"]);
        let occupied = |v: &Value| {
            v["occupied"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| p.to_string())
                .collect::<std::collections::BTreeSet<_>>()
        };
        assert!(!occupied(&before).is_empty());
        assert_eq!(occupied(&before), occupied(&after));
        assert_ne!(restored["serviceEpoch"], status["serviceEpoch"]);
        second.stop().await.unwrap();
        fs::write(dir(root).join(EXE), b"damaged").unwrap();
        assert!(verify(root, &release()).is_err());
        remove(root).unwrap();
        assert!(root
            .join("slam-maps")
            .read_dir()
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path()
            .join("map.json")
            .exists());
    }
}

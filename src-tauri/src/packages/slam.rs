//! Connect to a local adapter or a verified Studio child. No second ZMQ consumer.
pub mod managed;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::PathBuf, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
static PORT: Mutex<Option<u16>> = Mutex::new(None);
#[derive(Serialize, Deserialize)]
struct Connection {
    port: u16,
}
fn path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("packages/slam.json"))
}
pub fn initialize(app: AppHandle) {
    let port = path(&app)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<Connection>(&b).ok())
        .filter(|c| c.port >= 1024)
        .map(|c| c.port);
    *PORT.lock().unwrap_or_else(|e| e.into_inner()) = port;
}
fn configured() -> Option<u16> {
    if let Some((port,_))=managed::instance(){return Some(port);}
    *PORT.lock().unwrap_or_else(|e| e.into_inner())
}
pub fn tool() -> Option<Value> {
    configured().map(|_| json!({"name":"get_slam_status","description":"Read the desktop owner's connected Sourccey SLAM service: tracking, input freshness, sensor health and last map pose. Usable pose is null when tracking is lost or input is stale. Coordinates are metres/radians in the map frame. This tool cannot move hardware or change a map.","inputSchema":{"type":"object","properties":{},"additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false,"openWorldHint":false}}))
}
fn validate(mut value: Value) -> Result<Value, String> {
    if !value["tracking"].is_string()
        || !value["revision"].is_u64()
        || !value["scan"].is_array()
        || !value
            .get("pose")
            .is_some_and(|p| p.is_null() || p.is_object())
        || !matches!(value["age_basis"].as_str(), Some("acquisition" | "receipt"))
    {
        return Err("This port is not serving a compatible Sourccey SLAM API.".into());
    }
    let usable = value["tracking"] == "tracking"
        && value["age_s"]
            .as_f64()
            .is_some_and(|n| n.is_finite() && (0.0..2.0).contains(&n));
    value["usablePose"] = if usable {
        value["pose"].clone()
    } else {
        Value::Null
    };
    value["coordinateFrame"] = json!("map");
    value["receivedAt"] = json!(chrono::Utc::now().timestamp_millis());
    // Expose a stable opaque source identity, never its potentially private path.
    value["sourceId"] = value["source"].as_str().filter(|s| !s.is_empty()).map(|s| json!(format!("{:x}", Sha256::digest(s.as_bytes())))).unwrap_or(Value::Null);
    // Only the documented live adapter identity may identify a robot. Never
    // infer identity from arbitrary session paths, labels or a similar prefix.
    value["sourceRobotAddress"] = value["source"].as_str()
        .and_then(|s| s.strip_prefix("inkling/"))
        .and_then(|s| s.parse::<std::net::Ipv4Addr>().ok())
        .filter(|ip| ip.is_private())
        .map(|ip| json!(ip.to_string())).unwrap_or(Value::Null);
    let clock = &value["stream_clock"];
    value["serviceEpoch"] = clock["epoch"].as_str()
        .filter(|s| !s.is_empty() && s.len() <= 200)
        .filter(|_| clock["elapsed_ms"].as_f64().is_some_and(|n| n.is_finite() && n >= 0.0))
        .map(|s| json!(s)).unwrap_or(Value::Null);
    // The status tool does not need scan points, source paths, image history or motion proposals.
    let mut summary = serde_json::Map::new();
    for key in [
        "tracking",
        "sourceId",
        "sourceRobotAddress",
        "serviceEpoch",
        "time_ms",
        "revision",
        "age_s",
        "receipt_age_s",
        "age_basis",
        "input_hz",
        "pose",
        "usablePose",
        "coordinateFrame",
        "receivedAt",
        "health",
        "coverage",
        "stereo_configured",
    ] {
        if let Some(v) = value.get(key) {
            summary.insert(key.into(), v.clone());
        }
    }
    Ok(Value::Object(summary))
}
async fn query(port: u16) -> Result<Value, String> {
    if port < 1024 {
        return Err("Use a local SLAM port between 1024 and 65535.".into());
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;
    let started = std::time::Instant::now();
    let mut response=client.get(format!("http://127.0.0.1:{port}/api/status")).send().await.map_err(|_|format!("Sourccey SLAM is not available on port {port}. Start its local service and try again."))?;
    if !response.status().is_success() {
        return Err(format!(
            "SLAM returned HTTP {}.",
            response.status().as_u16()
        ));
    }
    let mut bytes = vec![];
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read SLAM status.")?
    {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("SLAM status exceeded the supported size.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let mut value: Value = serde_json::from_slice(&bytes).map_err(|_| "SLAM returned invalid status data.")?;
    // Account conservatively for time spent fetching the status. A slow reply
    // must not make an old observation usable again.
    for key in ["age_s", "receipt_age_s"] {
        if let Some(age) = value[key].as_f64().filter(|age| *age >= 0.0) {
            value[key] = json!(age + started.elapsed().as_secs_f64());
        }
    }
    let mut summary=validate(value.clone())?;
    if let Some((owned,epoch))=managed::instance(){
        if owned==port {
            if summary["serviceEpoch"]!=epoch{return Err("SLAM process changed.".into());}
            if let Some(address)=value["source"].as_str().and_then(|s|s.strip_prefix("studio/"))
                .and_then(|s|s.parse::<std::net::Ipv4Addr>().ok()).filter(|ip|ip.is_private()){
                summary["sourceRobotAddress"]=json!(address.to_string());
            }
        }
    }
    Ok(summary)
}
pub async fn status() -> Value {
    managed::reap().await;
    let Some(port) = configured() else {
        return json!({"status":"available","connected":false,"port":7410});
    };
    match query(port).await {
        Ok(summary) => json!({"status":"connected","connected":true,"port":port,"summary":summary}),
        Err(error) => json!({"status":"offline","connected":false,"port":port,"error":error}),
    }
}
pub async fn read_tool(args: &Value) -> Result<Value, String> {
    if !args.as_object().is_some_and(|m| m.is_empty()) {
        return Err("get_slam_status accepts no arguments.".into());
    }
    query(configured().ok_or("Connect the Sourccey SLAM package first.")?).await
}
#[tauri::command]
pub async fn connect_slam_package(app: AppHandle, port: u16) -> Result<Value, String> {
    let _guard=managed::external_lock().await?;
    let summary = query(port).await?;
    let target = path(&app)?;
    std::fs::create_dir_all(target.parent().ok_or("Invalid SLAM settings directory")?)
        .map_err(|e| e.to_string())?;
    std::fs::write(
        target,
        serde_json::to_vec(&Connection { port }).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    *PORT.lock().unwrap_or_else(|e| e.into_inner()) = Some(port);
    Ok(json!({"status":"connected","connected":true,"port":port,"summary":summary}))
}
#[tauri::command]
pub async fn disconnect_slam_package(app: AppHandle) -> Result<(), String> {
    let _guard=managed::external_lock().await?;
    let target = path(&app)?;
    if target.exists() {
        std::fs::remove_file(target).map_err(|e| e.to_string())?;
    }
    *PORT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    Ok(())
}
#[tauri::command]
pub async fn open_slam_package(app: AppHandle) -> Result<(), String> {
    let port = configured().ok_or("Connect Sourccey SLAM first.")?;
    query(port).await?;
    app.opener()
        .open_url(format!("http://127.0.0.1:{port}/"), None::<&str>)
        .map_err(|e| e.to_string())
}
/// The same local map API used by the SLAM viewer, with fixed routes and no
/// arbitrary URLs, filesystem paths, ingestion streams or manual-drive bypass.
pub async fn api_tool(operation: &str, params: &Value, data: &Value) -> Result<Value, String> {
    let port = configured().ok_or("Connect Sourccey SLAM first")?;
    let segment = |key: &str| -> Result<String, String> {
        let value = params[key]
            .as_str()
            .ok_or_else(|| format!("{key} is required"))?;
        if value.is_empty()
            || value.len() > 100
            || !value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        {
            return Err(format!("Invalid {key}"));
        }
        Ok(value.into())
    };
    let (method, path) = match operation {
        "status" => ("GET", "status".into()),
        "context" => ("GET", "context".into()),
        "map" => ("GET", "map".into()),
        "survey" => ("GET", "survey".into()),
        "memory" => ("GET", "memory".into()),
        "objects" => ("GET", "objects".into()),
        "rooms" => ("GET", "rooms".into()),
        "frame" => (
            "GET",
            format!("frame/{}/{}", segment("frame")?, segment("camera")?),
        ),
        "room_evidence" => (
            "GET",
            format!("rooms/{}/image/{}", segment("room")?, segment("camera")?),
        ),
        "heading" => ("GET", format!("rooms/{}/heading", segment("room")?)),
        "rotation_map" => ("GET", format!("agent/atlas/{}", segment("room")?)),
        "move_status" => ("GET", format!("agent/result/{}", segment("id")?)),
        "view_evidence" => (
            "GET",
            format!(
                "agent/atlas/{}/{}/{}",
                segment("room")?,
                segment("scan_ms")?,
                segment("camera")?
            ),
        ),
        "locate" => ("POST", "locate".into()),
        "remember" => ("POST", "objects".into()),
        "route" => ("POST", "route".into()),
        "sweep" => ("GET", format!("sweep/{}", segment("frame")?)),
        "observe" => ("POST", "agent/observe".into()),
        "assess_move" => ("POST", "agent/assess".into()),
        "propose_move" => ("POST", "agent/propose".into()),
        "capture_view" => ("POST", "agent/capture".into()),
        "self_returns" => ("GET", "agent/self-returns".into()),
        "reload_rooms" => ("POST", "rooms/reload".into()),
        "room_labels" => ("POST", format!("rooms/{}/labels", segment("room")?)),
        _ => return Err("Unsupported SLAM operation. Use the advertised map operations.".into()),
    };
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.request(
        reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?,
        format!("http://127.0.0.1:{port}/api/{path}"),
    );
    if method == "POST" {
        request = request.json(data);
    }
    let mut response = request
        .send()
        .await
        .map_err(|_| "SLAM request failed; a state-changing result may be uncertain.")?;
    let ok = response.status().is_success();
    let image = response
        .headers()
        .get("content-type")
        .is_some_and(|v| v.as_bytes().starts_with(b"image/jpeg"));
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read SLAM response")?
    {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("SLAM response exceeded the tool limit; request a compact view.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if !ok {
        return Err(format!("SLAM request returned HTTP {}", response.status()));
    }
    if image {
        use base64::Engine;
        return Ok(
            json!({"jpegBase64":base64::engine::general_purpose::STANDARD.encode(bytes),"mimeType":"image/jpeg","source":"slam","operation":operation}),
        );
    }
    serde_json::from_slice(&bytes).map_err(|_| "SLAM returned invalid JSON".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_recognized_adapter_addresses_are_exposed_as_robot_identity() {
        let value = json!({"tracking":"tracking","revision":1,"scan":[],"pose":{"x":0,"y":0},"age_basis":"acquisition","age_s":0.1,"source":"inkling/192.168.1.20","stream_clock":{"epoch":"process-1","elapsed_ms":10}});
        let result = validate(value.clone()).unwrap();
        assert_eq!(result["sourceRobotAddress"], "192.168.1.20");
        assert_eq!(result["serviceEpoch"], "process-1");
        assert!(result.get("source").is_none());
        for source in ["/private/session/192.168.1.20", "recording/192.168.1.20", "inkling/192.168.1.20/replay", "inkling/192.168.1.20.evil", "inkling/8.8.8.8"] {
            let mut v = value.clone();
            v["source"] = json!(source);
            assert!(validate(v).unwrap()["sourceRobotAddress"].is_null(), "{source}");
        }
        let mut legacy = value;
        legacy["stream_clock"] = Value::Null;
        assert!(validate(legacy).unwrap()["serviceEpoch"].is_null());
    }
    #[test]
    fn rejects_unrelated_services_and_keeps_missing_or_stale_pose_unusable() {
        assert!(validate(json!({"ok":true})).is_err());
        let value = json!({"tracking":"tracking","revision":1,"scan":[],"pose":{"x":1,"y":2,"theta":0},"age_basis":"receipt","age_s":0.1,"source":"private/path"});
        let result = validate(value.clone()).unwrap();
        assert_eq!(result["usablePose"]["x"], 1);
        assert!(result.get("source").is_none());
        assert!(result.get("scan").is_none());
        for (tracking, age) in [("lost", 0.1), ("stale", 0.1), ("tracking", 3.0)] {
            let mut v = value.clone();
            v["tracking"] = json!(tracking);
            v["age_s"] = json!(age);
            assert!(validate(v).unwrap()["usablePose"].is_null());
        }
        let mut v = value;
        v["pose"] = Value::Null;
        assert!(validate(v).unwrap()["usablePose"].is_null());
    }
    #[tokio::test]
    async fn only_reads_status_from_explicit_loopback_port() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let worker = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0; 4096];
            let n = stream.read(&mut request).await.unwrap();
            assert!(String::from_utf8_lossy(&request[..n]).starts_with("GET /api/status "));
            let body=json!({"tracking":"waiting","revision":0,"scan":[],"pose":null,"age_basis":"receipt","age_s":null}).to_string();
            stream
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
        });
        assert_eq!(query(port).await.unwrap()["tracking"], "waiting");
        worker.await.unwrap();
        assert!(query(80).await.is_err());
        assert!(read_tool(&json!({"url":"http://example.org"}))
            .await
            .is_err());
    }
}

//! A lightweight transport worker, independent of the optional LeRobot package.
use crate::services::setup::local_setup_service::LocalSetupService;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, Mutex},
};

type Reply = oneshot::Sender<Result<Value, String>>;
struct Worker {
    child: Child,
    reader: tauri::async_runtime::JoinHandle<()>,
    input: Arc<Mutex<ChildStdin>>,
    pending: Arc<Mutex<HashMap<String, Reply>>>,
}
static WORKER: OnceLock<Mutex<Option<Worker>>> = OnceLock::new();
fn worker() -> &'static Mutex<Option<Worker>> {
    WORKER.get_or_init(|| Mutex::new(None))
}

async fn spawn(app: &AppHandle) -> Result<Worker, String> {
    let app = app.clone();
    let (uv, script) = tauri::async_runtime::spawn_blocking(move || {
        let root = app
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("robot-bridge");
        std::fs::create_dir_all(root.join("robot-protocol")).map_err(|e| e.to_string())?;
        for (name, contents) in [
            (
                "worker.py",
                include_str!("../../../scripts/robot_bridge/worker.py"),
            ),
            (
                "robot_control.py",
                include_str!("../../../scripts/robot_bridge/robot_control.py"),
            ),
            (
                "robot-protocol/sourccey_pb2.py",
                include_str!("../../../scripts/robot_bridge/robot-protocol/sourccey_pb2.py"),
            ),
        ] {
            std::fs::write(root.join(name), contents).map_err(|e| e.to_string())?;
        }
        Ok::<_, String>((
            if std::env::var_os("SOURCCEY_ROBOT_PYTHON").is_some() {
                std::path::PathBuf::new()
            } else {
                LocalSetupService::resolve_uv_binary(&app)?
            },
            root.join("worker.py"),
        ))
    })
    .await
    .map_err(|e| e.to_string())??;
    let mut command = if let Some(python) = std::env::var_os("SOURCCEY_ROBOT_PYTHON") {
        Command::new(python)
    } else {
        let mut command = Command::new(uv);
        command.args([
            "run",
            "--isolated",
            "--no-project",
            "--python",
            "3.12",
            "--with",
            "pyzmq>=26,<28",
            "--with",
            "protobuf>=6.31,<7",
            "python",
        ]);
        command
    };
    command
        .args(["-u", "-B"])
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not start robot transport: {e}"))?;
    let input = Arc::new(Mutex::new(
        child
            .stdin
            .take()
            .ok_or("Robot transport input is unavailable")?,
    ));
    let output = child
        .stdout
        .take()
        .ok_or("Robot transport output is unavailable")?;
    let pending: Arc<Mutex<HashMap<String, Reply>>> = Arc::new(Mutex::new(HashMap::new()));
    let replies = pending.clone();
    let reader = tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(output).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if line.len() > 1_450_000 {
                break;
            }
            let Ok(response) = serde_json::from_str::<Value>(&line) else {
                break;
            };
            let Some(id) = response["id"].as_str() else {
                continue;
            };
            if let Some(reply) = replies.lock().await.remove(id) {
                let result = if response["ok"] == true {
                    Ok(response["data"].clone())
                } else {
                    Err(response["error"]
                        .as_str()
                        .unwrap_or("Robot operation failed")
                        .to_owned())
                };
                let _ = reply.send(result);
            }
        }
        for (_, reply) in replies.lock().await.drain() {
            let _ = reply.send(Err("Robot transport stopped. Reconnect the robot.".into()));
        }
    });
    Ok(Worker {
        child,
        reader,
        input,
        pending,
    })
}

pub async fn request(app: &AppHandle, op: &str, args: Value) -> Result<Value, String> {
    let (input, pending) = {
        let mut guard = worker().lock().await;
        if let Some(current) = guard.as_mut() {
            if current.reader.inner().is_finished() || current
                .child
                .try_wait()
                .map_err(|e| e.to_string())?
                .is_some()
            {
                *guard = None;
            }
        }
        if guard.is_none() {
            if op == "status" {
                return Ok(json!({"connections":[]}));
            }
            if !matches!(op, "connect" | "restore") {
                return Err("Connect the robot observation link first.".into());
            }
            *guard = Some(spawn(app).await?);
        }
        let current = guard.as_ref().ok_or("Robot transport is unavailable")?;
        (current.input.clone(), current.pending.clone())
    };
    let id = uuid::Uuid::new_v4().to_string();
    let mut body = args.as_object().cloned().ok_or("Invalid robot request")?;
    body.insert("id".into(), json!(id));
    body.insert("op".into(), json!(op));
    let (send, receive) = oneshot::channel();
    {
        let mut queue = pending.lock().await;
        if queue.len() >= 32 {
            return Err("Robot transport is busy. Try again.".into());
        }
        queue.insert(id.clone(), send);
    }
    let line = serde_json::to_string(&body).map_err(|e| e.to_string())? + "\n";
    if let Err(error) = input.lock().await.write_all(line.as_bytes()).await {
        pending.lock().await.remove(&id);
        return Err(format!("Robot transport is unavailable: {error}"));
    }
    // First connect may prepare the small transport environment; no ML runtime is installed.
    let deadline = if op == "connect" { 180 } else { 12 };
    let result = tokio::time::timeout(Duration::from_secs(deadline), receive).await;
    pending.lock().await.remove(&id);
    match result {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("Robot transport stopped. Reconnect the robot.".into()),
        Err(_) => Err("Robot transport timed out. Reconnect and check the network.".into()),
    }
}

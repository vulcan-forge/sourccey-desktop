//! Desktop-only camera ingress. MCP can operate an explicitly delegated session,
//! but cannot open devices, supply images, read credentials or choose a model.
use super::{
    astra::{self, Astra},
    execution, robot_io,
};
use crate::services::directory::directory_service::DirectoryService;
use serde_json::{json, Value};
use std::{
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{
    io::AsyncWriteExt,
    process::Command,
    sync::{oneshot, Mutex},
};

const SPEED: f64 = 0.1;
const GAP: Duration = Duration::from_millis(800);
const MAX_AGE: Duration = Duration::from_secs(4);
const MAX_FRAMES: usize = 1200;
type Result<T> = std::result::Result<T, String>;

struct Pending {
    started: Instant,
    pose: Vec<u8>,
    result: oneshot::Receiver<Result<String>>,
}
struct Session {
    id: String,
    nonce: String,
    ip: String,
    gestures: String,
    running: bool,
    recording: bool,
    started: Instant,
    last: Instant,
    pending: Option<Pending>,
    last_action: String,
    frames: Vec<Value>,
}
struct State {
    agent: Option<Astra>,
    session: Option<Session>,
    saving: bool,
    outcome: Option<(String, String)>,
}
static STATE: Mutex<State> = Mutex::const_new(State {
    agent: None,
    session: None,
    saving: false,
    outcome: None,
});

impl State {
    fn public(&self, id: &str) -> Value {
        let active = self.session.as_ref().filter(|s| s.id == id);
        json!({"model":astra::MODEL,"connected":self.agent.is_some(),"armed":active.is_some(),"awaitingAgent":active.is_some_and(|s|!s.running),"recordOnStart":active.is_some_and(|s|s.recording),
        "running":active.is_some_and(|s|s.running),"recording":active.is_some_and(|s|s.running && s.recording),
        "frames":active.map_or(0,|s|s.frames.len()),"action":active.map(|s|&s.last_action),
        "saving":self.saving,"message":self.outcome.as_ref().filter(|(robot,_)|robot==id).map(|(_,msg)|msg)})
    }
    fn finish(&mut self, reason: &str) {
        let Some(session) = self.session.take() else {
            return;
        };
        let id = session.id;
        self.outcome = Some((id.clone(), reason.into()));
        if session.frames.is_empty() {
            return;
        }
        self.saving = true;
        tauri::async_runtime::spawn(async move {
            let result = save(session.frames).await;
            let mut state = STATE.lock().await;
            state.saving = false;
            let detail = match result {
                Ok(name) => format!("Saved {name}"),
                Err(e) => format!("Recording failed. {e}"),
            };
            if let Some((robot, message)) = &mut state.outcome {
                if *robot == id {
                    message.push_str(&format!(" {detail}"));
                }
            }
        });
    }
}

async fn save(frames: Vec<Value>) -> Result<String> {
    let name = format!("camera-{}", uuid::Uuid::new_v4());
    let root = DirectoryService::get_lerobot_cache_dir()?
        .join("vulcan-studio")
        .join(&name);
    // Publish only complete episodes to the Replay browser.
    let staging = root
        .parent()
        .unwrap()
        .with_file_name("vulcan-recording")
        .join(format!(".{name}.partial"));
    let mut cmd = Command::new(DirectoryService::get_python_path()?);
    cmd.args([
        "-B",
        "-c",
        include_str!("../../../scripts/robot_bridge/camera_dataset.py"),
    ])
    .arg(&staging)
    .stdin(Stdio::piped())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd
        .spawn()
        .map_err(|_| "Check your LeRobot installation.")?;
    let bytes = tauri::async_runtime::spawn_blocking(move || serde_json::to_vec(&frames))
        .await
        .map_err(|_| "Could not prepare episode.")?
        .map_err(|_| "Invalid recording.")?;
    let status = tokio::time::timeout(Duration::from_secs(180), async {
        let mut input = child.stdin.take().ok_or("Missing dataset input.")?;
        input
            .write_all(&bytes)
            .await
            .map_err(|_| "Could not send samples to LeRobot.")?;
        drop(input);
        child
            .wait()
            .await
            .map_err(|_| "Could not finish the recording.")
    })
    .await
    .map_err(|_| "Dataset export timed out.")??;
    if !status.success() {
        return Err("Check LeRobot v3, robot feedback and disk space.".into());
    }
    std::fs::create_dir_all(root.parent().unwrap())
        .map_err(|_| "Could not open the dataset folder.")?;
    std::fs::rename(&staging, &root).map_err(|_| "Could not publish the finished episode.")?;
    Ok(format!("vulcan-studio/{name}"))
}

pub async fn stop(id: &str, reason: &str) {
    let mut state = STATE.lock().await;
    if state.session.as_ref().is_some_and(|s| s.id == id) {
        state.finish(reason);
    }
}
pub async fn disarm_on_exit() {
    let mut state = STATE.lock().await;
    state.agent = None;
    state.finish("App closed.");
}

pub async fn wait_for_export() {
    // The child process has its own three-minute deadline.
    while STATE.lock().await.saving {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}
pub async fn watchdog() {
    let mut state = STATE.lock().await;
    if state
        .session
        .as_ref()
        .is_some_and(|s| s.last.elapsed() > GAP)
    {
        state.finish("Camera timed out. Stopped.");
    }
}
pub fn blocks_maintenance() -> bool {
    STATE
        .try_lock()
        .map_or(true, |state| state.session.is_some() || state.saving)
}

pub async fn occupied(id: &str) -> bool {
    STATE
        .lock()
        .await
        .session
        .as_ref()
        .is_some_and(|s| s.id == id)
}

pub fn tools() -> Vec<Value> {
    [
        ("get_camera_teleop","Check GPT-6.3 Astra connection, delegation, last action and LeRobot recording status. No camera images."),
        ("start_camera_teleop","Start GPT-6.3 Astra camera control using the gestures and recording choice approved on this robot's Teleoperator tab. Requires Allow agent start."),
        ("stop_camera_teleop","Disarm camera control and finalize any local LeRobot episode. Use stop_robot for a host stop.")
    ].into_iter().map(|(name,description)|{
        let read=name=="get_camera_teleop";
        json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":{"robot_id":{"type":"string"}},"required":["robot_id"],"additionalProperties":false},
        "annotations":{"readOnlyHint":read,"destructiveHint":!read,"openWorldHint":name=="start_camera_teleop"}})
    }).collect()
}

pub async fn tool(robot: &Value, name: &str, args: &Value) -> Result<Value> {
    let definition = tools()
        .into_iter()
        .find(|t| t["name"] == name)
        .ok_or("Unknown teleoperator tool.")?;
    execution::validate_schema(&definition["inputSchema"], args)?;
    let (id, ip) = execution::target(robot)?;
    let mut state = STATE.lock().await;
    match name {
        "start_camera_teleop" => {
            if state.agent.is_none() {
                return Err(astra::REQUIRED.into());
            }
            let s = state
                .session
                .as_mut()
                .filter(|s| s.id == id && s.ip == ip && !s.running && s.last.elapsed() < GAP)
                .ok_or("Open Teleoperator on this robot and choose Allow agent start.")?;
            s.running = true;
            s.started = Instant::now();
        }
        "stop_camera_teleop" if state.session.as_ref().is_some_and(|s| s.id == id) => {
            state.finish("Stopped.")
        }
        _ => {}
    }
    Ok(state.public(id))
}

fn is_wheel(action: &str) -> bool {
    matches!(action, "forward" | "backward" | "turn_left" | "turn_right")
}
fn permitted(action: &str, gestures: &str, connection: &Value) -> bool {
    let caps = &connection["observation"]["telemetry"]["capabilities"];
    if is_wheel(action) {
        return !gestures.trim().is_empty() && caps["base_ready"] == true;
    }
    let Some((side, _)) = action.split_once('_') else {
        return action == "hold";
    };
    caps["joint_units"] == "normalized" && caps["arms"][side]["ready"] == true
}

fn command(action: &str) -> Result<Value> {
    if action == "hold" {
        return Ok(json!({}));
    }
    if is_wheel(action) {
        return Ok(json!({"operation":"drive","direction":action,"speed":SPEED,"durationMs":150}));
    }
    let (side, pose) = action.split_once('_').ok_or("Unknown pose.")?;
    if !matches!(side, "left" | "right") {
        return Err("Unknown arm.".into());
    }
    let (joint, delta) = match pose {
        "raise" => ("shoulder_lift", 1),
        "lower" => ("shoulder_lift", -1),
        "bend" => ("elbow_flex", 1),
        "extend" => ("elbow_flex", -1),
        "open" => ("gripper", 1),
        "close" => ("gripper", -1),
        _ => return Err("Unknown gesture.".into()),
    };
    Ok(json!({"operation":"servo","joint":joint,"side":side,"delta":delta}))
}

// Compare a downsampled luminance grid to the pose sent for inference.
// Moving away while waiting cancels the step. This is not a presence detector.
fn similar(a: &[u8], b: &[u8]) -> bool {
    a.len() == 768
        && b.len() == a.len()
        && a.iter()
            .zip(b)
            .filter(|(x, y)| x.abs_diff(**y) > 30)
            .count()
            < 16
}

impl Session {
    async fn tick(&mut self, agent: Astra, body: &Value, connection: &Value) -> Result<()> {
        let now = Instant::now();
        if self.last.elapsed() > GAP || self.started.elapsed() > Duration::from_secs(300) {
            return Err("Session expired. Stopped.".into());
        }
        self.last = now;
        if !self.running {
            return Ok(());
        }
        let jpeg = body["jpeg"]
            .as_str()
            .filter(|s| {
                s.starts_with("/9j/")
                    && s.len() <= 90000
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
            })
            .ok_or("Invalid camera frame.")?;
        let pose: Vec<u8> =
            serde_json::from_value(body["pose"].clone()).map_err(|_| "Invalid camera sample.")?;
        if pose.len() != 768 {
            return Err("Missing camera sample.".into());
        }
        let mut sent = json!({});
        if let Some(p) = &mut self.pending {
            if p.started.elapsed() > MAX_AGE {
                return Err("Prediction expired. Stopped.".into());
            }
            match p.result.try_recv() {
                Ok(result) => {
                    let action = result?;
                    let action = if similar(&p.pose, &pose)
                        && permitted(&action, &self.gestures, connection)
                    {
                        action
                    } else {
                        "hold".into()
                    };
                    self.pending = None;
                    let mut control = command(&action)?;
                    if action != "hold" {
                        control["controllerId"] = json!("camera-teleop");
                        control["sequence"] = json!(chrono::Utc::now().timestamp_micros());
                        sent = robot_io::request(
                            &execution::app()?,
                            "control",
                            json!({"ipAddress":self.ip,"control":control}),
                        )
                        .await?;
                        execution::record(&self.id, "camera_teleop", "sent", sent.clone(), true);
                    }
                    self.last_action = action;
                }
                Err(oneshot::error::TryRecvError::Closed) => {
                    return Err("Prediction interrupted.".into())
                }
                Err(oneshot::error::TryRecvError::Empty) => {}
            }
        } else {
            let (tx, rx) = oneshot::channel();
            let image = jpeg.to_owned();
            let gestures = self.gestures.clone();
            self.pending = Some(Pending {
                pose,
                started: now,
                result: rx,
            });
            tauri::async_runtime::spawn(async move {
                let mut tx = tx;
                tokio::select! {
                    _=tx.closed()=>{},
                    result=agent.predict(&image,&gestures)=>{let _=tx.send(result);}
                }
            });
        }
        if self.recording {
            self.frames.push(json!({"state":connection["observation"]["state"],"sent":sent,"speed":SPEED,"jpeg":jpeg,"elapsed":now.duration_since(self.started).as_secs_f64()}));
            if self.frames.len() >= MAX_FRAMES {
                return Err("Recording complete.".into());
            }
        }
        Ok(())
    }
}

pub async fn native(token: &str, action: &str, body: &Value) -> Result<Value> {
    let arrived = Instant::now();
    let id = body["robot_id"].as_str().ok_or("Choose a robot.")?;
    let nonce = body["nonce"].as_str().unwrap_or("");
    match action {
        "connect" => {
            let agent = Astra::connect(body["key"].as_str().unwrap_or("").trim()).await?;
            let mut state = STATE.lock().await;
            if state.session.is_some() {
                return Err("Stop camera control first.".into());
            }
            state.agent = Some(agent);
            return Ok(state.public(id));
        }
        "status" | "disconnect" | "stop" => {
            let mut state = STATE.lock().await;
            if action == "disconnect" {
                state.finish("Disconnected.");
                state.agent = None;
            } else if action == "stop"
                && state
                    .session
                    .as_ref()
                    .is_some_and(|s| s.id == id && s.nonce == nonce)
            {
                state.finish("Stopped.");
            }
            return Ok(state.public(id));
        }
        "arm" | "frame" => {}
        _ => return Err("Unknown camera operation.".into()),
    }
    if uuid::Uuid::parse_str(nonce).is_err() {
        return Err("Invalid camera session.".into());
    }
    let robot = super::registry::browser_robots(token)["robots"]
        .as_array()
        .and_then(|list| {
            list.iter()
                .find(|r| r["id"] == id && r["bridgeId"] == "desktop-lan")
        })
        .cloned()
        .ok_or("Connect a desktop LAN robot.")?;
    let (_, ip) = execution::target(&robot)?;
    let recording = body["record"] == true;
    if action == "arm" && recording && !execution::lerobot_installed().await {
        return Err("Install LeRobot to record.".into());
    }
    let _guard = execution::camera_guard(id).await?;
    let connection = execution::live(&robot).await?;
    if connection["commandsEnabled"] != true
        || connection["status"] != "connected"
        || connection["observationAgeSeconds"]
            .as_f64()
            .is_none_or(|age| age > 0.75)
    {
        stop(id, "Robot link unavailable. Stopped.").await;
        return Err("Check live observations and enable actions on the host.".into());
    }
    let mut state = STATE.lock().await;
    let agent = state.agent.clone().ok_or(astra::REQUIRED)?;
    if action == "arm" {
        if state.session.is_some() || state.saving || connection["control"]["active"] == true {
            return Err("Finish the previous operation first.".into());
        }
        let gestures = body["gestures"]
            .as_str()
            .filter(|g| g.len() <= 640 && !g.chars().any(char::is_control))
            .ok_or("Use a short gesture description.")?;
        let now = Instant::now();
        state.session = Some(Session {
            id: id.into(),
            ip: ip.into(),
            nonce: nonce.into(),
            started: now,
            last: now,
            gestures: gestures.into(),
            running: body["delegate"] != true,
            recording,
            pending: None,
            last_action: "hold".into(),
            frames: vec![],
        });
        state.outcome = None;
    } else if let Some(s) = state
        .session
        .as_mut()
        .filter(|s| s.id == id && s.ip == ip && s.nonce == nonce)
    {
        if arrived.elapsed() > Duration::from_millis(250) {
            state.finish("Camera sample expired. Stopped.");
        } else if let Err(err) = s.tick(agent, body, &connection).await {
            state.finish(&err);
            if err == astra::REQUIRED {
                state.agent = None;
            }
        }
    } else {
        return Err("Camera session ended.".into());
    }
    Ok(state.public(id))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn ending_session_cancels_pending_prediction_and_hides_camera_data() {
        let (sender, rx) = oneshot::channel();
        let now = Instant::now();
        let mut state = State {
            agent: None,
            saving: false,
            outcome: None,
            session: Some(Session {
                id: "robot".into(),
                nonce: "private ticket".into(),
                ip: "192.168.1.2".into(),
                gestures: "private mappings".into(),
                running: true,
                recording: false,
                started: now,
                last: now,
                pending: Some(Pending {
                    started: now,
                    pose: vec![0; 768],
                    result: rx,
                }),
                last_action: "hold".into(),
                frames: vec![],
            }),
        };
        assert_eq!(state.public("other")["running"], false);
        assert_eq!(state.public("robot")["running"], true);
        assert!(!state.public("robot").to_string().contains("private"));
        state.finish("Stopped.");
        assert!(sender.send(Ok("forward".into())).is_err());
        assert_eq!(state.public("robot")["armed"], false);
    }

    #[test]
    fn movement_is_bounded() {
        for action in ["forward", "backward", "turn_left", "turn_right"] {
            let c = command(action).unwrap();
            assert_eq!(c["durationMs"], 150);
            assert_eq!(c["speed"], 0.1);
        }
        for side in ["left", "right"] {
            for pose in ["open", "close", "raise", "lower", "bend", "extend"] {
                let c = command(&format!("{side}_{pose}")).unwrap();
                assert_eq!(c["side"], side);
                assert_eq!(c["delta"].as_i64().unwrap().abs(), 1);
            }
        }
        let base = json!({"observation":{"telemetry":{"capabilities":{"base_ready":true}}}});
        assert!(permitted("forward", "thumb up = forward", &base));
        assert!(!permitted("forward", "", &base));
        assert!(!permitted("left_raise", "", &base));
        assert!(!permitted("turn_left", "point to turn", &Value::Null));
        assert_eq!(command("hold").unwrap(), json!({}));
        assert!(command("right_drive").is_err());
        assert!(!similar(&[1; 768], &[200; 768]));
        assert!(similar(&[120; 768], &[122; 768]));
    }
    #[tokio::test]
    async fn cannot_inject_a_camera_or_choose_a_different_model() {
        let robot = json!({"id":"test","bridgeId":"desktop-lan","ipAddress":"192.168.1.1"});
        for args in [
            json!({"robot_id":"test","model":"other"}),
            json!({"robot_id":"test","jpeg":"abc"}),
            json!({"robot_id":"test"}),
        ] {
            assert!(tool(&robot, "start_camera_teleop", &args).await.is_err());
        }
    }
}

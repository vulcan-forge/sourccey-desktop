//! Shared robot operations for the desktop panel and owner-scoped LLM tools.
use crate::modules::control::{
    controllers::remote_control::{
        remote_inference_controller::RemoteInferenceConfig,
        remote_replay_controller::RemoteReplayConfig, remote_teleop_controller::RemoteTeleopConfig,
    },
    services::remote_control::{
        remote_inference_service::{RemoteInferenceProcess, RemoteInferenceService},
        remote_replay_service::{RemoteReplayProcess, RemoteReplayService},
        remote_teleop_service::{RemoteTeleopProcess, RemoteTeleopService},
    },
};
use crate::{
    database::connection::DatabaseManager, services::setup::local_setup_service::LocalSetupService,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Mutex, OnceLock},
};
use tauri::{AppHandle, Listener, Manager};

static APP: OnceLock<AppHandle> = OnceLock::new();
#[derive(Default)]
struct History {
    events: VecDeque<Value>,
    actions: VecDeque<Value>,
    active: Option<String>,
    connected: bool,
    ip: Option<String>,
    endpoint: Option<Value>,
    last_link_event: Option<Value>,
    next_restore: Option<std::time::Instant>,
    status: Option<String>,
    key_generation: u64,
}
static HISTORY: OnceLock<Mutex<HashMap<String, History>>> = OnceLock::new();
// Only session lifecycle changes share this lock. Never block a stop on a handshake.
static LIFECYCLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static OPERATION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static PACKAGE_MAINTENANCE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub struct PackageMaintenance;
impl Drop for PackageMaintenance {
    fn drop(&mut self) { PACKAGE_MAINTENANCE.store(false, std::sync::atomic::Ordering::SeqCst); }
}
/// Serializes runtime maintenance with controller starts. Stop remains available.
pub fn package_maintenance() -> Result<PackageMaintenance, String> {
    let _guard = OPERATION.try_lock().map_err(|_| "A robot command is in progress. Try again.")?;
    if super::camera_teleop::blocks_maintenance() || history().values().any(|h| h.active.is_some()) {
        return Err("Stop active robot operations before changing installed packages or models.".into());
    }
    if PACKAGE_MAINTENANCE.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err("A package operation is already in progress.".into());
    }
    Ok(PackageMaintenance)
}
fn history() -> std::sync::MutexGuard<'static, HashMap<String, History>> {
    HISTORY
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}
pub(super) fn app() -> Result<AppHandle, String> {
    APP.get()
        .cloned()
        .ok_or("Desktop robot execution is unavailable".into())
}

// The discovery socket is not the lifetime of a native LAN connection.
// Release local work on detach, retaining only the verified endpoint and sensors.
pub(super) async fn detach_workspace(id: &str) {
    let ip = history().get(id).filter(|h| h.connected).and_then(|h| h.ip.clone());
    let (Some(ip), Ok(handle)) = (ip, app()) else { return };
    let result = super::robot_io::request(&handle, "suspend", json!({"ipAddress":ip})).await;
    super::camera_teleop::stop(id, "Workspace detached.").await;
    let stopped = stop_lerobot(&handle, id).await;
    record(id, "workspace_link", "detached",
        json!({"releaseError":result.err(),"operationError":stopped.err()}), false);
}

pub(super) fn connected_endpoints() -> HashMap<String, Value> {
    history().iter().filter(|(_, h)| h.connected)
        .filter_map(|(id, h)| Some((id.clone(), h.endpoint.clone()?))).collect()
}

fn missing_endpoint(entry: &mut History, ip: Option<&str>) -> Option<Value> {
    if !entry.connected || entry.ip.as_deref() != ip
        || entry.next_restore.is_some_and(|at| at > std::time::Instant::now()) {
        return None;
    }
    let endpoint = entry.endpoint.clone()?;
    entry.next_restore = Some(std::time::Instant::now() + std::time::Duration::from_secs(3));
    Some(endpoint)
}

async fn recover_missing_worker(handle: &AppHandle, id: &str, ip: Option<&str>) {
    let Ok(_guard) = LIFECYCLE.try_lock() else { return };
    // A stale monitor snapshot must never undo an explicit Disconnect.
    let endpoint = history().get_mut(id).and_then(|entry| missing_endpoint(entry, ip));
    if let Some(endpoint) = endpoint {
        let result = super::robot_io::request(handle, "restore", endpoint).await;
        record(id, "robot_transport", if result.is_ok() { "restoring" } else { "failed" },
               json!({"error":result.err()}), false);
    }
}

pub fn initialize(handle: AppHandle) {
    if APP.set(handle.clone()).is_err() {
        return;
    }
    let monitor = handle.clone();
    tauri::async_runtime::spawn(async move {
        let mut timer = tokio::time::interval(std::time::Duration::from_millis(500));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            super::camera_teleop::watchdog().await;
            let data = super::robot_io::request(&monitor, "status", json!({})).await;
            let connections = data
                .as_ref()
                .ok()
                .and_then(|v| v["connections"].as_array())
                .cloned()
                .unwrap_or_default();
            let watched: Vec<(String, Option<String>, Option<String>)> = history()
                .iter()
                .filter(|(_, h)| h.connected)
                .map(|(id, h)| (id.clone(), h.ip.clone(), h.active.clone()))
                .collect();
            for (id, ip, active) in watched {
                let connection = connections
                    .iter()
                    .find(|c| c["ipAddress"].as_str() == ip.as_deref());
                if let Some(connection) = connection {
                    super::registry::update_native_observation(&id, connection);
                }
                let state = if data.is_err() { "transport_error" } else {
                    connection.and_then(|c| c["status"].as_str()).unwrap_or("disconnected")
                };
                let event = connection.and_then(|c| c.get("lastLinkEvent")).cloned();
                let changed = {
                    let mut h = history();
                    let entry = h.entry(id.clone()).or_default();
                    let changed = entry.status.as_deref() != Some(state) || entry.last_link_event != event;
                    entry.status = Some(state.into());
                    entry.last_link_event = event.clone();
                    changed
                };
                if changed {
                    record(&id, "observation_link", state, json!({
                        "event":event, "workerError":data.as_ref().err(),
                        "commandReady":connection.map(|c| &c["commandReady"]),
                        "observationReady":connection.map(|c| &c["observationReady"]),
                        "ageSeconds":connection.map(|c| &c["observationAgeSeconds"]),
                        "lastInterruption":connection.map(|c| &c["lastInterruption"]),
                        "invalidPackets":connection.map(|c| &c["invalidPackets"]),
                        "lastObservationError":connection.map(|c| &c["lastObservationError"])
                    }), false);
                }
                if active.is_some()
                    && connection.is_none_or(|c| {
                        c["commandReady"] == false || c["observationAgeSeconds"]
                            .as_f64()
                            .is_none_or(|age| age > 2.0)
                    })
                {
                    let result = stop_lerobot(&monitor, &id).await;
                    record(
                        &id,
                        "lerobot_link_loss",
                        if result.is_ok() {
                            "stopped"
                        } else {
                            "stop_failed"
                        },
                        json!({"message":result.err().unwrap_or_else(||"Local process stopped after observation loss".into())}),
                        false,
                    );
                }
                // A living worker owns all socket retries, even while stale.
                if connection.is_none() && data.is_ok() {
                    recover_missing_worker(&monitor, &id, ip.as_deref()).await;
                }
            }
        }
    });
    for event_name in [
        "teleop-log",
        "replay-log",
        "inference-log",
        "teleop-process-shutdown",
        "replay-process-shutdown",
        "inference-process-shutdown",
    ] {
        let label = event_name.to_owned();
        handle.listen(event_name, move |event| {
            let value: Value = serde_json::from_str(event.payload()).unwrap_or(Value::Null);
            if let Some(line) = value.as_str() {
                if let Some((id, message)) = line.strip_prefix('[').and_then(|s| s.split_once("] "))
                {
                    record(
                        id,
                        &label,
                        "log",
                        json!({"message":message.chars().take(2000).collect::<String>()}),
                        false,
                    );
                    if line.contains("process terminated")
                        || line.contains("process Terminated")
                        || line.contains("process exited")
                    {
                        history().entry(id.into()).or_default().active = None;
                    }
                }
            } else if let Some(id) = value["nickname"].as_str() {
                history().entry(id.into()).or_default().active = None;
                record(id, &label, "process_exit", value.clone(), false);
            }
        });
    }
}
pub(super) fn record(id: &str, operation: &str, status: &str, detail: Value, action: bool) {
    let entry = json!({"id":uuid::Uuid::new_v4().to_string(),"at":chrono::Utc::now().timestamp_millis(),"operation":operation,"status":status,"detail":detail});
    let mut all = history();
    let h = all.entry(id.into()).or_default();
    h.events.push_back(entry.clone());
    while h.events.len() > 250 {
        h.events.pop_front();
    }
    if action {
        h.actions.push_back(entry);
        while h.actions.len() > 100 {
            h.actions.pop_front();
        }
    }
}
pub async fn lerobot_installed() -> bool {
    let Ok(app) = app() else {
        return false;
    };
    tauri::async_runtime::spawn_blocking(move || {
        LocalSetupService::check_status(&app).is_ok_and(|s| s.installed)
    })
    .await
    .unwrap_or(false)
}
// Setup can involve a slow environment probe. Never hold up telemetry or SSH
// readiness checks for it. Operations still verify the installation directly.
async fn package_status_for_display() -> bool {
    #[derive(Default)]
    struct Cache {
        checked: Option<std::time::Instant>,
        installed: bool,
        refreshing: bool,
    }
    static CACHE: OnceLock<tokio::sync::Mutex<Cache>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    let mut state = cache.lock().await;
    if !state.refreshing && state.checked.is_none_or(|at| at.elapsed() >= std::time::Duration::from_secs(5)) {
        state.refreshing = true;
        tauri::async_runtime::spawn(async move {
            let installed = lerobot_installed().await;
            let mut state = cache.lock().await;
            state.installed = installed;
            state.checked = Some(std::time::Instant::now());
            state.refreshing = false;
        });
    }
    state.installed
}
pub fn is_tool(name: &str) -> bool {
    matches!(
        name,
        "connect_robot"
            | "disconnect_robot"
            | "get_robot_observations"
            | "get_robot_actions"
            | "get_robot_events"
            | "get_robot_capabilities"
            | "get_robot_camera"
            | "drive_robot"
            | "release_robot"
            | "step_robot_joint"
            | "stop_robot"
            | "list_lerobot_datasets"
            | "list_lerobot_models"
            | "start_lerobot_teleop"
            | "set_lerobot_teleop_keys"
            | "start_lerobot_replay"
            | "start_lerobot_policy"
    )
}
pub fn requires_lerobot(name: &str) -> bool {
    name.contains("lerobot")
}
pub fn is_mutating(name: &str) -> bool {
    matches!(
        name,
        "connect_robot"
            | "disconnect_robot"
            | "drive_robot"
            | "release_robot"
            | "step_robot_joint"
            | "stop_robot"
            | "start_lerobot_teleop"
            | "set_lerobot_teleop_keys"
            | "start_lerobot_replay"
            | "start_lerobot_policy"
    )
}
fn schema(name: &str, description: &str, fields: Value, required: &[&str]) -> Value {
    let mut properties = fields.as_object().cloned().unwrap_or_default();
    properties.insert("robot_id".into(), json!({"type":"string"}));
    let mut needs = vec!["robot_id"];
    needs.extend(required);
    json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":needs,"additionalProperties":false},"annotations":{"readOnlyHint":!is_mutating(name),"destructiveHint":is_mutating(name),"openWorldHint":false}})
}
pub fn tools(lerobot: bool) -> Vec<Value> {
    let mut tools = vec![
        schema("connect_robot","Verify a robot's live observation and command links. Does not move the robot.",json!({}),&[]),
        schema("disconnect_robot","Stop local execution and disconnect this robot.",json!({}),&[]),
        schema("get_robot_observations","Read all reported joint/base state, sensors, camera metadata, telemetry, freshness and running operation. History is fetched separately unless requested.",json!({"include_history":{"type":"boolean"}}),&[]),
        schema("get_robot_capabilities","Inspect advertised motion support and installed package capabilities before choosing a tool.",json!({"joint_feedback":{"type":"boolean"}}),&[]),
        schema("get_robot_actions","Read bounded action history including failed and successful requests.",json!({"limit":{"type":"integer","minimum":1,"maximum":50}}),&[]),
        schema("get_robot_events","Read connection, action, error and LeRobot process events.",json!({"limit":{"type":"integer","minimum":1,"maximum":50}}),&[]),
        schema("get_robot_camera","Read a fresh advertised camera JPEG frame. Returns image data and capture time.",json!({"camera":{"type":"string","maxLength":80}}),&["camera"]),
        schema("drive_robot","Send a bounded base or lift movement; requires fresh observations and advertised hardware support. Sent is not proof of movement.",json!({"link_epoch":{"type":"string","maxLength":64},"direction":{"type":"string","enum":["forward","backward","left","right","turn_left","turn_right","up","down"]},"speed":{"type":"number","minimum":0.05,"maximum":1},"duration_ms":{"type":"integer","minimum":100,"maximum":1000},"controller_id":{"type":"string","maxLength":100},"sequence":{"type":"integer","minimum":0,"maximum":9007199254740991u64}}),&["direction"]),
        schema("release_robot","Release a manual controller without disarming robot actions. Controller and sequence fence delayed input.",json!({"controller_id":{"type":"string","maxLength":100},"sequence":{"type":"integer","minimum":0,"maximum":9007199254740991u64}}),&["controller_id","sequence"]),
        schema("step_robot_joint","Send one calibrated joint target (-100..100, gripper 0..100) or one relative delta (up to ten units). Use exactly one. jog_direction is only for a bounded held jog.",json!({"link_epoch":{"type":"string","maxLength":64},"side":{"type":"string","enum":["left","right"]},"joint":{"type":"string","enum":["shoulder_pan","shoulder_lift","elbow_flex","wrist_flex","wrist_roll","gripper"]},"delta":{"type":"number","minimum":-10,"maximum":10},"waypoint":{"type":"number","minimum":-100,"maximum":100},"target":{"type":"number","minimum":-100,"maximum":100},"jog_direction":{"type":"number","enum":[-1,1]}}),&["side","joint"]),
        schema("stop_robot","Stop local teleop, replay or policy processes and send stop_motion to the host. Inspect reported state to confirm physical stopping.",json!({}),&[]),
    ];
    if lerobot {
        tools.extend([
        schema("list_lerobot_datasets","List installed local replay datasets and their episode counts.",json!({}),&[]),
        schema("list_lerobot_models","List downloaded package policies and cached local models. Package policies include pinned revisions and declared observation/action features; downloading is not proof of robot compatibility.",json!({}),&[]),
        schema("start_lerobot_teleop","Start installed LeRobot teleoperation with explicitly selected leader serial ports. Requires the standard Sourccey 5555/5556 transport.",json!({"left_arm_port":{"type":"string"},"right_arm_port":{"type":"string"},"fps":{"type":"integer","minimum":1,"maximum":120}}),&["left_arm_port","right_arm_port"]),
        schema("set_lerobot_teleop_keys","Set or release the keyboard input for an active LeRobot teleop session. Empty keys releases all input.",json!({"keys":{"type":"array","items":{"type":"string"},"maxItems":8}}),&["keys"]),
        schema("start_lerobot_replay","Replay one local dataset episode through installed LeRobot. Requires standard Sourccey ports.",json!({"repo_id":{"type":"string"},"root":{"type":"string"},"episode":{"type":"integer","minimum":0},"fps":{"type":"integer","minimum":1,"maximum":120}}),&["repo_id","episode"]),
        schema("start_lerobot_policy","Run an installed LeRobot policy for a bounded duration with an explicit task. Requires standard Sourccey ports.",json!({"model_path":{"type":"string"},"task":{"type":"string","maxLength":1000},"duration_s":{"type":"number","minimum":1,"maximum":600},"fps":{"type":"integer","minimum":1,"maximum":120}}),&["model_path","task"]),
    ]);
    }
    tools
}
fn validate(name: &str, args: &Value) -> Result<(), String> {
    let definition = tools(true)
        .into_iter()
        .find(|t| t["name"] == name)
        .ok_or("Unknown robot tool")?;
    validate_schema(&definition["inputSchema"],args)?;
    if name == "step_robot_joint" {
        let absolute = args.get("target").is_some();
        if absolute == args.get("delta").is_some()
            || args["delta"].as_f64() == Some(0.0)
            || (absolute && args.get("waypoint").is_some())
            || (!absolute && args.get("jog_direction").is_some())
            || (args["joint"] == "gripper" && args["target"].as_f64().is_some_and(|t| t < 0.0))
        {
            return Err("Choose one valid joint target or nonzero delta".into());
        }
    }
    if name == "set_lerobot_teleop_keys"
        && args["keys"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| !["w", "a", "s", "d", "q", "e", "r", "f"].contains(&v.as_str().unwrap_or("")))
    {
        return Err("Unsupported teleop key".into());
    }
    Ok(())
}
pub(super) fn validate_schema(schema: &Value, args: &Value) -> Result<(), String> {
    let input = args.as_object().ok_or("Tool arguments must be an object")?;
    for required in schema["required"].as_array().unwrap() {
        if !input.contains_key(required.as_str().unwrap()) {
            return Err(format!("Missing {}", required));
        }
    }
    for (key, value) in input {
        let spec = &schema["properties"][key];
        if spec.is_null() {
            return Err(format!("Unexpected tool argument: {key}"));
        }
        let valid = match spec["type"].as_str() {
            Some("string") => value.as_str().is_some_and(|s| {
                !s.is_empty()
                    && s.len() <= spec["maxLength"].as_u64().unwrap_or(1024) as usize
                    && !s.chars().any(char::is_control)
            }),
            Some("boolean") => value.is_boolean(),
            Some("integer") => value.is_i64() || value.is_u64(),
            Some("number") => value.as_f64().is_some_and(f64::is_finite),
            Some("object") => value.as_object().is_some_and(|object|object.len()<=spec["maxProperties"].as_u64().unwrap_or(20) as usize && value.to_string().len()<=16384),
            Some("array") => value.as_array().is_some_and(|values| {
                values.len() <= spec["maxItems"].as_u64().unwrap_or(8) as usize
                    && values.len() >= spec["minItems"].as_u64().unwrap_or(0) as usize
                    && values.iter().all(|item| {
                        if spec["items"]["type"] == "object" {
                            validate_schema(&spec["items"], item).is_ok()
                        } else {
                            item.is_string()
                        }
                    })
            }),
            _ => false,
        };
        if !valid {
            return Err(format!("Invalid {key}"));
        }
        if spec["enum"]
            .as_array()
            .is_some_and(|values| !values.contains(value))
        {
            return Err(format!("Unsupported {key}"));
        }
        if let Some(number) = value.as_f64() {
            if spec["minimum"].as_f64().is_some_and(|n| number < n)
                || spec["maximum"].as_f64().is_some_and(|n| number > n)
            {
                return Err(format!("{key} is out of range"));
            }
        }
    }
    Ok(())
}
pub(super) fn target(robot: &Value) -> Result<(&str, &str), String> {
    let id = robot["id"].as_str().ok_or("Unknown robot")?;
    if robot["bridgeId"] != "desktop-lan" {
        return Err("This bridge does not advertise a desktop execution transport.".into());
    }
    let ip = robot["ipAddress"]
        .as_str()
        .ok_or("Robot has no LAN endpoint")?;
    if !ip
        .parse::<std::net::Ipv4Addr>()
        .is_ok_and(|ip| ip.is_private())
    {
        return Err("Use a private robot LAN address".into());
    }
    Ok((id, ip))
}
pub(super) async fn camera_guard(id:&str) -> Result<tokio::sync::MutexGuard<'static, ()>,String> {
    let guard=OPERATION.lock().await;
    if PACKAGE_MAINTENANCE.load(std::sync::atomic::Ordering::SeqCst)
        || LocalSetupService::desktop_setup_progress().running
        || history().get(id).is_some_and(|h|h.active.is_some()) {
        return Err("Finish package maintenance or the current robot operation first.".into());
    }
    Ok(guard)
}
pub(super) async fn live(robot: &Value) -> Result<Value, String> {
    live_for(robot, false).await
}

async fn live_for(robot: &Value, compact: bool) -> Result<Value, String> {
    let (id, ip) = target(robot)?;
    if !history().get(id).is_some_and(|h| h.connected && h.ip.as_deref() == Some(ip)) {
        return Err("Connect this robot first".into());
    }
    let data = super::robot_io::request(
        &app()?, "status", json!({"ipAddress":ip,"jointFeedback":compact}),
    ).await?;
    data["connections"]
        .as_array()
        .and_then(|list| list.iter().find(|c| c["ipAddress"] == ip))
        .cloned()
        .ok_or("Robot observation link is unavailable. Reconnect the robot.".into())
}
pub async fn execute(robot: &Value, name: &str, args: &Value) -> Result<Value, String> {
    validate(name, args)?;
    if !is_mutating(name) {
        return execute_recorded(robot, name, args).await;
    }
    let (robot, name, args) = (robot.clone(), name.to_owned(), args.clone());
    // A cancelled HTTP/chat wait must not orphan a half-started native process.
    tauri::async_runtime::spawn(async move { execute_recorded(&robot, &name, &args).await })
        .await
        .map_err(|e| format!("Robot execution task failed: {e}"))?
}
async fn execute_recorded(robot: &Value, name: &str, args: &Value) -> Result<Value, String> {
    let id = robot["id"].as_str().ok_or("Unknown robot")?;
    let action = is_mutating(name);
    if action {
        record(id, name, "requested", args.clone(), true);
    }
    let mut result = execute_inner(robot, name, args).await;
    if let Ok(value) = &mut result {
        if let Some(object) = value.as_object_mut() {
            object.insert("robotId".into(), json!(id));
        }
    }
    if action {
        match &result {
            Ok(value) => record(id, name, "accepted", value.clone(), true),
            Err(error) => record(id, name, "failed", json!({"message":error}), true),
        }
    }
    result
}
async fn execute_inner(robot: &Value, name: &str, args: &Value) -> Result<Value, String> {
    let id = robot["id"].as_str().ok_or("Unknown robot")?;
    if matches!(name, "get_robot_events" | "get_robot_actions") {
        let h = history();
        let entry = h.get(id);
        let limit = args["limit"].as_u64().unwrap_or(20) as usize;
        let entries = entry.map(|h| {
            if name == "get_robot_events" {
                &h.events
            } else {
                &h.actions
            }
        });
        let items = entries
            .map(|entries| {
                entries
                    .iter()
                    .rev()
                    .take(limit)
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        return Ok(if name == "get_robot_events" {
            json!({"events":items})
        } else {
            json!({"actions":items})
        });
    }
    // Empty keyboard input always releases controls, including after link loss.
    if name == "set_lerobot_teleop_keys"
        && args["keys"].as_array().is_some_and(|keys| keys.is_empty())
    {
        RemoteTeleopService::update_keyboard_state(id, &[])?;
        history().entry(id.into()).or_default().key_generation += 1;
        return Ok(json!({"status":"input_released"}));
    }
    let installed = if requires_lerobot(name) {
        lerobot_installed().await
    } else if matches!(name, "get_robot_capabilities" | "get_robot_observations") {
        package_status_for_display().await
    } else {
        false
    };
    if requires_lerobot(name) && !installed {
        return Err("Install the LeRobot package before using this tool.".into());
    }
    if matches!(name, "get_robot_capabilities" | "get_robot_observations") {
        let connection = if target(robot).is_ok() {
            live_for(robot, args["joint_feedback"] == true).await.ok()
        } else {
            None
        };
        let h = history();
        let entry = h.get(id);
        return Ok(
            json!({"robotId":id,"connection":connection,"reportedRobot":robot,"lerobotInstalled":installed,
            "executionTransport":robot["bridgeId"]=="desktop-lan","activeOperation":entry.and_then(|h| h.active.clone()),
            "actions":if args["include_history"]==true{entry.map(|h| &h.actions).cloned().unwrap_or_default()}else{VecDeque::new()},"events":if args["include_history"]==true{entry.map(|h| &h.events).cloned().unwrap_or_default()}else{VecDeque::new()}}),
        );
    }
    let (id, ip) = target(robot)?;
    let app = app()?;
    if name == "connect_robot" {
        if robot["hostRunning"] == false {
            return Err("Start the robot host before connecting".into());
        }
        let _guard = LIFECYCLE.lock().await;
        let endpoint = json!({"ipAddress":ip,"commandPort":robot["commandPort"].as_u64().unwrap_or(5555),
                              "observationPort":robot["observationPort"].as_u64().unwrap_or(5556)});
        let result = super::robot_io::request(&app, "connect", endpoint.clone()).await?;
        {
            let mut h = history();
            let entry = h.entry(id.into()).or_default();
            entry.connected = true;
            entry.ip = Some(ip.into());
            entry.endpoint = Some(endpoint);
            entry.next_restore = None;
        }
        return Ok(result);
    }
    if name == "release_robot" {
        return super::robot_io::request(&app,"control",json!({"ipAddress":ip,"control":{"operation":"release","controllerId":args["controller_id"],"sequence":args["sequence"]}})).await;
    }
    if matches!(name, "stop_robot" | "disconnect_robot") {
        super::camera_teleop::stop(id,"Robot stopped.").await;
        let mut errors = vec![];
        if let Err(error) = stop_lerobot(&app, id).await {
            errors.push(error);
        }
        if let Err(error) = super::robot_io::request(
            &app,
            "control",
            json!({"ipAddress":ip,"control":{"operation":"stop"}}),
        )
        .await
        {
            errors.push(error);
        }
        if name == "disconnect_robot" {
            let _guard = LIFECYCLE.lock().await;
            {
                let mut h = history();
                let entry = h.entry(id.into()).or_default();
                entry.connected = false;
                entry.endpoint = None;
            }
            if let Err(error) = super::robot_io::request(&app, "disconnect", json!({"ipAddress":ip})).await {
                errors.push(error);
            }
        }
        return Ok(
            json!({"status":if errors.is_empty(){"stop_sent"}else{"stop_incomplete"},"errors":errors,"physicalStopConfirmed":false}),
        );
    }
    if name == "list_lerobot_datasets" {
        return serde_json::to_value(RemoteReplayService::discover_datasets()?)
            .map_err(|e| e.to_string());
    }
    if name == "list_lerobot_models" {
        use crate::modules::ai_model::services::ai_model_service::{
            AiModelFilters, AiModelService,
        };
        let db = app
            .try_state::<DatabaseManager>()
            .ok_or("Desktop database is unavailable")?
            .get_connection()
            .clone();
        let service = AiModelService::new(db);
        service
            .sync_ai_models_from_cache()
            .await
            .map_err(|e| e.to_string())?;
        let models = service
            .get_ai_models_paginated(
                AiModelFilters {},
                crate::utils::pagination::PaginationParameters {
                    page: Some(1),
                    page_size: Some(100),
                },
            )
            .await
            .map_err(|e| e.to_string())?;
        let mut result = crate::packages::installed_models(&app)?;
        result.retain(|m| m["status"] == "downloaded");
        result.extend(models.data.into_iter().filter_map(|m| serde_json::to_value(m).ok()));
        return Ok(json!(result));
    }
    // The worker checks the observation's age at read time. Avoid fetching
    // the entire status payload again for every camera and every frame.
    if name == "get_robot_camera" {
        if !history().get(id).is_some_and(|h| h.connected && h.ip.as_deref() == Some(ip)) {
            return Err("Connect this robot first".into());
        }
        return super::robot_io::request(
            &app, "camera", json!({"ipAddress":ip,"camera":args["camera"]}),
        ).await;
    }
    // A delayed status read or operation lock must not turn an old intent
    // into a fresh servo command after the UI's cancellation deadline.
    let submitted_ms = chrono::Utc::now().timestamp_millis();
    let connection = live_for(robot, name == "step_robot_joint").await?;
    if connection["status"] != "connected"
        || connection["observationAgeSeconds"].as_f64().is_none_or(|age| age > 0.75)
    {
        return Err("Fresh robot observations are required. Waiting for the connection.".into());
    }
    if requires_lerobot(name) && connection["commandsEnabled"] != true {
        return Err("The robot host must advertise protocol 1 command expiry and stop support before LeRobot execution.".into());
    }
    let _operation = OPERATION.lock().await;
    if super::camera_teleop::occupied(id).await {
        return Err("Stop Teleoperator before using another controller.".into());
    }
    if PACKAGE_MAINTENANCE.load(std::sync::atomic::Ordering::SeqCst)
        || LocalSetupService::desktop_setup_progress().running {
        return Err("Wait for package maintenance to finish before starting robot commands.".into());
    }
    if name == "set_lerobot_teleop_keys" {
        if history().get(id).and_then(|h| h.active.as_deref()) != Some("teleop") {
            return Err("Start LeRobot teleop first".into());
        }
        let keys: Vec<String> = args["keys"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str().map(String::from))
            .collect();
        RemoteTeleopService::update_keyboard_state(id, &keys)?;
        let generation = {
            let mut h = history();
            let entry = h.entry(id.into()).or_default();
            entry.key_generation += 1;
            entry.key_generation
        };
        let key_id = id.to_owned();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(350)).await;
            if history()
                .get(&key_id)
                .is_some_and(|h| h.key_generation == generation)
            {
                let _ = RemoteTeleopService::update_keyboard_state(&key_id, &[]);
            }
        });
        return Ok(json!({"status":"input_updated","keys":keys}));
    }
    if history().get(id).and_then(|h| h.active.as_ref()).is_some() {
        return Err(
            "Stop the running LeRobot operation before starting another controller.".into(),
        );
    }
    if matches!(name, "drive_robot" | "step_robot_joint") {
        let mut control = if name == "drive_robot" {
            json!({"operation":"drive","direction":args["direction"],"speed":args["speed"].as_f64().unwrap_or(0.2),"durationMs":args["duration_ms"].as_u64().unwrap_or(350)})
        } else {
            let mut servo = json!({"operation":"servo","side":args["side"],"joint":args["joint"]});
            for (input, field) in [("target","target"), ("jog_direction","jogDirection"),
                                   ("delta","delta"), ("waypoint","waypoint")] {
                if let Some(value) = args.get(input) {
                    servo[field] = value.clone();
                }
            }
            servo
        };
        if let Some(epoch) = args.get("link_epoch").or_else(||connection.get("linkEpoch")) {
            control["linkEpoch"] = epoch.clone();
        }
        control["controllerId"] = args.get("controller_id").cloned().unwrap_or_else(||json!(format!("desktop-{id}")));
        control["sequence"] = args.get("sequence").cloned().unwrap_or_else(||json!(chrono::Utc::now().timestamp_micros() as u64));
        return super::robot_io::request(
            &app,
            "control",
            json!({"ipAddress":ip,"control":control,"submittedAtMs":submitted_ms}),
        )
        .await;
    }
    if robot["commandPort"].as_u64().unwrap_or(5555) != 5555
        || robot["observationPort"].as_u64().unwrap_or(5556) != 5556
    {
        return Err("LeRobot requires robot command port 5555 and observation port 5556. Manual controls support advertised ports.".into());
    }
    let db = app
        .try_state::<DatabaseManager>()
        .ok_or("Desktop database is unavailable")?
        .get_connection()
        .clone();
    let fps = args["fps"].as_i64().unwrap_or(30) as i32;
    let operation = match name {
        "start_lerobot_teleop" => "teleop",
        "start_lerobot_replay" => "replay",
        "start_lerobot_policy" => "policy",
        _ => return Err("Unknown robot execution operation".into()),
    };
    history().entry(id.into()).or_default().active = Some(operation.into());
    let started = async {
        Ok::<_, String>(match name {
            "start_lerobot_teleop" => (
                "teleop",
                RemoteTeleopService::start_teleop(
                    app.clone(),
                    db,
                    &app.state::<RemoteTeleopProcess>(),
                    RemoteTeleopConfig {
                        nickname: id.into(),
                        remote_ip: ip.into(),
                        left_arm_port: args["left_arm_port"].as_str().unwrap().into(),
                        right_arm_port: args["right_arm_port"].as_str().unwrap().into(),
                        keyboard: "sourccey_keyboard".into(),
                        fps,
                        display_data: false,
                    },
                )
                .await?,
            ),
            "start_lerobot_replay" => (
                "replay",
                RemoteReplayService::start_replay(
                    app.clone(),
                    db,
                    &app.state::<RemoteReplayProcess>(),
                    RemoteReplayConfig {
                        nickname: id.into(),
                        remote_ip: ip.into(),
                        repo_id: args["repo_id"].as_str().unwrap().into(),
                        root: args["root"].as_str().map(String::from),
                        episode: args["episode"].as_i64().unwrap(),
                        fps,
                        play_sounds: false,
                    },
                )
                .await?,
            ),
            "start_lerobot_policy" => (
                "policy",
                RemoteInferenceService::start_inference(
                    app.clone(),
                    db,
                    &app.state::<RemoteInferenceProcess>(),
                    RemoteInferenceConfig {
                        nickname: id.into(),
                        remote_ip: ip.into(),
                        model_path: args["model_path"].as_str().unwrap().into(),
                        single_task: args["task"].as_str().unwrap().into(),
                        fps,
                        episode_time_s: Some(args["duration_s"].as_f64().unwrap_or(30.0)),
                        display_data: false,
                        display_ip: None,
                        display_port: None,
                        display_compressed_images: true,
                    },
                )
                .await?,
            ),
            _ => return Err("Unknown robot execution operation".into()),
        })
    }
    .await;
    let (operation, message) = match started {
        Ok(started) => started,
        Err(error) => {
            history().entry(id.into()).or_default().active = None;
            return Err(error);
        }
    };
    Ok(
        json!({"status":"process_started","operation":operation,"message":message,"physicalExecutionConfirmed":false}),
    )
}
async fn stop_lerobot(app: &AppHandle, id: &str) -> Result<(), String> {
    let _guard = OPERATION.lock().await;
    let active = history().get(id).and_then(|h| h.active.clone());
    if active.is_none() {
        return Ok(());
    }
    let db = app
        .try_state::<DatabaseManager>()
        .ok_or("Desktop database is unavailable")?
        .get_connection()
        .clone();
    match active.as_deref() {
        Some("teleop") => {
            RemoteTeleopService::update_keyboard_state(id, &[])?;
            RemoteTeleopService::stop_immediately(
                app,
                db,
                &app.state::<RemoteTeleopProcess>(),
                id,
            )?;
        }
        Some("replay") => {
            RemoteReplayService::stop_immediately(
                app,
                db,
                &app.state::<RemoteReplayProcess>(),
                id,
            )?;
        }
        Some("policy") => {
            RemoteInferenceService::stop_immediately(
                app,
                db,
                &app.state::<RemoteInferenceProcess>(),
                id,
            )?;
        }
        _ => {}
    }
    history().entry(id.into()).or_default().active = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn restore_only_verified_endpoint_and_never_after_disconnect() {
        let mut session = super::History::default();
        let ip = Some("192.168.1.20");
        assert!(super::missing_endpoint(&mut session, ip).is_none());
        session.connected = true;
        session.ip = ip.map(String::from);
        session.endpoint = Some(serde_json::json!({"ipAddress":ip, "commandPort":5555,"observationPort":5556}));
        assert!(super::missing_endpoint(&mut session, Some("192.168.1.21")).is_none());
        assert_eq!(super::missing_endpoint(&mut session, ip), session.endpoint);
        assert!(super::missing_endpoint(&mut session, ip).is_none());
        session.connected = false;
        session.next_restore = None;
        assert!(super::missing_endpoint(&mut session, ip).is_none());
    }
    use super::*;
    #[test]
    fn validates_bounded_execution_and_rejects_endpoint_overrides() {
        assert!(validate(
            "drive_robot",
            &json!({"robot_id":"test","direction":"forward","speed":0.2,"duration_ms":350})
        )
        .is_ok());
        let target = json!({"robot_id":"test","side":"left","joint":"shoulder_pan","target":-25});
        assert!(validate("step_robot_joint", &target).is_ok());
        for (key, value) in [("target",json!(101)), ("delta",json!(1)), ("waypoint",json!(1)),
                             ("joint",json!("gripper")), ("jog_direction",json!(0))] {
            let mut bad = target.clone();
            bad[key] = value;
            assert!(validate("step_robot_joint", &bad).is_err());
        }
        for delta in [0.1, 1.0, -10.0, 10.0, 10.1, 0.0] {
            let args = json!({"robot_id":"test","side":"left","joint":"shoulder_pan","delta":delta});
            assert_eq!(validate("step_robot_joint", &args).is_ok(), delta != 0.0 && delta <= 10.0);
        }
        for args in [
            json!({"robot_id":"test","direction":"forward","speed":4}),
            json!({"robot_id":"test","direction":"forward","duration_ms":999999}),
            json!({"robot_id":"test","direction":"forward","ipAddress":"1.1.1.1"}),
        ] {
            assert!(validate("drive_robot", &args).is_err());
        }
        assert!(validate(
            "set_lerobot_teleop_keys",
            &json!({"robot_id":"test","keys":["shell"]})
        )
        .is_err());
        assert!(validate(
            "start_lerobot_policy",
            &json!({"robot_id":"test","model_path":"a/b","task":"fold","duration_s":1000})
        )
        .is_err());
    }
    #[test]
    fn base_tools_remain_available_without_the_package() {
        let base = tools(false);
        assert!(base.iter().any(|t| t["name"] == "get_robot_observations"));
        assert!(base.iter().any(|t| t["name"] == "drive_robot"));
        assert!(!base.iter().any(|t| t["name"] == "start_lerobot_policy"));
        assert!(tools(true)
            .iter()
            .any(|t| t["name"] == "start_lerobot_replay"));
    }
    #[tokio::test]
    async fn package_gate_is_enforced_before_any_execution() {
        let result = execute(
            &json!({"id":"test"}),
            "start_lerobot_policy",
            &json!({"robot_id":"test","model_path":"model","task":"fold"}),
        )
        .await;
        assert!(result.unwrap_err().contains("Install the LeRobot"));
    }
}

pub async fn shutdown() {
    super::camera_teleop::disarm_on_exit().await;
    let ids: Vec<String> = history()
        .iter()
        .filter(|(_, h)| h.active.is_some())
        .map(|(id, _)| id.clone())
        .collect();
    if let Ok(app) = app() {
        for id in ids {
            let _ = stop_lerobot(&app, &id).await;
        }
    }
    super::camera_teleop::wait_for_export().await;
}

// Opt-in smoke test. This process has no Tauri hardware services. The
// in-memory robot has a documentation-only address and no attached driver.
#[cfg(test)]
#[tokio::test]
#[ignore = "uses one signed-in Codex turn on an isolated robot fixture"]
async fn codex_simulated_drive_proposal() {
    use super::{ai,registry};
    let socket=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin=format!("http://{}",socket.local_addr().unwrap());
    let routes=registry::router().nest("/ai",ai::router(origin.clone()));
    let server=tokio::spawn(async move { axum::serve(socket,routes).await.unwrap() });
    let client=reqwest::Client::builder().no_proxy().build().unwrap();
    let workspace:Value=client.post(format!("{origin}/registry/workspaces")).send().await.unwrap().json().await.unwrap();
    let owner=workspace["token"].as_str().unwrap();
    registry::trust_native_owner(owner);
    let id="simulated-drive-only";
    registry::update_desktop_lan(owner,vec![json!({"id":id,"name":"Simulated robot","bridgeId":"desktop-lan","ipAddress":"192.0.2.1","simulator":true})]);
    {
        let mut entries=history();
        let entry=entries.entry(id.into()).or_default();
        entry.connected=true;
        entry.endpoint=Some(json!({"ipAddress":"192.0.2.1"}));
    }
    assert!(registry::local_agent_turn(owner,id));
    let request=|op:&str|client.post(format!("{origin}/ai/{op}")).header("x-vulcan-workspace",owner);
    let setup:Value=request("connect").json(&json!({"provider":"codex"})).send().await.unwrap().json().await.unwrap();
    let model=setup["connections"][0]["models"].as_array().expect("signed-in Codex catalog").iter().find(|m|{
        let name=m["name"].as_str().unwrap_or("").to_ascii_lowercase().replace(' ',"-");
        (name=="gpt-6.3-astra" || m["id"]=="gpt-6.3-astra") && m["efforts"].as_array().is_some_and(|v|v.contains(&json!("medium")))
    }).expect("GPT-6.3 Astra Medium must be in the provider catalog");
    let body=json!({"requestId":uuid::Uuid::new_v4().to_string(),"provider":"codex","model":model["id"],"effort":"medium","fast":false,
        "toolsEnabled":true,"studioRobot":id,"messages":[{"role":"user","content":"Move forward for 1 second please\n\nStudio simulated robot only. Current Studio view: robot_id simulated-drive-only, fresh true, controlsEnabled true, actionsEnabled true, speed medium 0.9. Propose one drive_robot call with explicit speed and duration_ms for operator review. Do not claim movement."}]});
    let reply:Value=request("chat").json(&body).send().await.unwrap().json().await.unwrap();
    server.abort();
    let entry=history().remove(id).unwrap();
    assert!(entry.actions.is_empty());
    if let Some(error)=reply["error"].as_str(){panic!("Studio chat failed: {error}");}
    let calls=reply["tools"].as_array().unwrap();
    let summaries=reply["summaries"].as_array().map_or(0,Vec::len);
    println!("{} medium, {} tool records, {} public summaries",model["id"],calls.len(),summaries);
    let proposals=calls.iter().filter(|c|c["name"]=="drive_robot" && c["result"]["executed"]==false).collect::<Vec<_>>();
    assert!(proposals.len()<=1);
    let message=reply["message"].as_str().unwrap().trim();
    let payload=message.strip_prefix("<studio_call>").and_then(|s|s.strip_suffix("</studio_call>"))
        .expect("Studio must receive a reviewable proposal");
    let proposed:Value=serde_json::from_str(payload).unwrap();
    if let Some(tool)=proposals.first() {
        assert_eq!(tool["result"]["studioRequest"],proposed);
    } else {
        assert!(calls.is_empty() || calls.iter().all(|c|c["name"]!="drive_robot"));
    }
    assert_eq!(proposed["name"],"drive_robot");
    assert_eq!(proposed["arguments"]["duration_ms"],1000);
    assert_eq!(proposed["arguments"]["direction"],"forward");
    assert_eq!(proposed["arguments"]["speed"],0.9);
    assert_eq!(proposed["arguments"].as_object().unwrap().len(),3);
}

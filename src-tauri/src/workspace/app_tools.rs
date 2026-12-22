//! Native application services shared by chat, MCP and authenticated API calls.
use crate::{packages, services::setup::local_setup_service::LocalSetupService};
use serde_json::{json, Value};
use tauri::{Emitter, Manager};
fn schema(
    name: &str,
    description: &str,
    properties: Value,
    required: &[&str],
    read: bool,
) -> Value {
    json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},"annotations":{"readOnlyHint":read,"destructiveHint":!read,"openWorldHint":false}})
}
pub fn tools() -> Vec<Value> {
    vec![
    schema("list_packages","Read the actual desktop package catalog, installed runtimes, downloaded policies and SLAM connection. Robot Harness helpers are built into Desktop; LeRobot supports installation; SLAM can run as a verified local package or connect to a local service. Starting live mapping requires operator opt-in in Packages.",json!({}),&[],true),
    schema("get_package_progress","Read runtime setup and policy download progress/errors. Starting an operation is not completion; poll this tool.",json!({}),&[],true),
    schema("install_package","Install, repair, remove a managed runtime or add its AI engine. Only the LeRobot installer is currently available. Active robot operations must stop first. Returns started; poll get_package_progress.",json!({"package_id":{"type":"string","enum":["lerobot"]},"action":{"type":"string","enum":["install","repair","ai-engine","remove"]}}),&["package_id","action"],false),
    schema("preview_package_model","Review a public policy repository. Returns a pinned revision, size, checksums and a download plan ID. Inspect before calling download_package_model.",json!({"package_id":{"type":"string","enum":["lerobot"]},"repo_id":{"type":"string","maxLength":200},"revision":{"type":"string","maxLength":128}}),&["package_id","repo_id"],false),
    schema("download_package_model","Download a previously reviewed policy plan, never an arbitrary URL. Poll get_package_progress for verification and completion.",json!({"plan_id":{"type":"string","maxLength":100}}),&["plan_id"],false),
    schema("cancel_package_download","Cancel the active policy download. Verified files remain available for resuming.",json!({}),&[],false),
    schema("retry_package_download","Resume a failed/cancelled reviewed policy download.",json!({}),&[],false),
    schema("remove_package_model","Remove a managed downloaded model by catalog ID. Refuses active robot operations.",json!({"model_id":{"type":"string","maxLength":200}}),&["model_id"],false),
    schema("stop_slam_package","Stop only the Studio-owned SLAM process and save its local map. External services and robot motion are unchanged.",json!({}),&[],false),
    schema("connect_slam_package","Connect the existing local SLAM service on its configured loopback port. Does not launch another hardware consumer.",json!({"port":{"type":"integer","minimum":1024,"maximum":65535}}),&["port"],false),
    schema("disconnect_slam_package","Disconnect the desktop SLAM integration; preserve maps.",json!({}),&[],false),
    schema("open_slam_map","Open the connected SLAM map on this desktop.",json!({}),&[],false),
    schema("slam_api","Call the connected SLAM viewer's real map APIs. Supports status/context/map/survey/memory/objects/rooms/self_returns; frame, room_evidence, heading, rotation_map, move_status, view_evidence, sweep use parameters; locate/remember/route/observe/assess_move/propose_move/capture_view/reload_rooms/room_labels use data. Positions are service-reported map/scanner coordinates, never assume a fresh usable pose. Proposals do not prove execution. No arbitrary endpoint or hardware bypass.",json!({"operation":{"type":"string","enum":["status","context","map","survey","memory","objects","rooms","frame","room_evidence","heading","rotation_map","move_status","view_evidence","locate","remember","route","sweep","observe","assess_move","propose_move","capture_view","self_returns","reload_rooms","room_labels"]},"parameters":{"type":"object","maxProperties":8},"data":{"type":"object","maxProperties":20}}),&["operation"],false),
    schema("get_ai_connections","List validated model connections, available models and the default selection. Never returns API keys or subscription credentials.",json!({}),&[],true),
    schema("set_ai_default","Choose a connected provider and available model as the default for new conversations.",json!({"provider":{"type":"string","maxLength":40},"model":{"type":"string","maxLength":200}}),&["provider","model"],false),
    schema("refresh_ai_models","Refresh a connected provider's validated catalog without generating text.",json!({"provider":{"type":"string","maxLength":40}}),&["provider"],false),
    schema("disconnect_ai_provider","Disconnect a model provider from this app session. Does not revoke a vendor subscription.",json!({"provider":{"type":"string","maxLength":40}}),&["provider"],false),
    schema(
            "studio_controls",
            "Operate the selected live Studio session. inspect returns tabs, control and follow state. follow, find_left and find_right open a local person tracking preview only. The operator must select a person and hold to move. cancel_follow closes it. panel, camera, speed take matching fields. lidar takes range in metres. focus_tab/close_tab take title. clear_logs clears the view. open_arms before set_step (step in units/s), preview or target (side, joint, target; gripper 0..100). Only target and reset_arms (optional step) request physical motion. Require visible, enabled Arm joints. cancel_arm stops the active UI stream. Check inspect and observations for completion. Never retry motion automatically.",
            json!({
              "robot_id": {
                "type": "string",
                "maxLength": 128
              },
              "action": {
                "type": "string",
                "enum": [
                  "inspect",
                  "panel",
                  "camera",
                  "lidar",
                  "speed",
                  "clear_logs",
                  "follow",
                  "find_left",
                  "find_right",
                  "cancel_follow",
                  "open_arms",
                  "set_step",
                  "preview",
                  "target",
                  "reset_arms",
                  "cancel_arm",
                  "focus_tab",
                  "close_tab"
                ]
              },
              "panel": {
                "type": "string",
                "enum": [
                  "drive",
                  "status",
                  "settings",
                  "images",
                  "qa",
                  "calibration",
                  "chat"
                ]
              },
              "camera": {
                "type": "string",
                "enum": [
                  "all",
                  "front_left",
                  "front_bottom",
                  "front_right",
                  "wrist_left",
                  "wrist_right"
                ]
              },
              "range": {
                "type": "integer",
                "enum": [
                  1,
                  2,
                  6
                ]
              },
              "speed": {
                "type": "string",
                "enum": [
                  "slow",
                  "medium",
                  "fast"
                ]
              },
              "step": {
                "type": "number",
                "minimum": 0.1,
                "maximum": 100
              },
              "side": {
                "type": "string",
                "enum": [
                  "left",
                  "right"
                ]
              },
              "joint": {
                "type": "string",
                "enum": [
                  "shoulder_pan",
                  "shoulder_lift",
                  "elbow_flex",
                  "wrist_flex",
                  "wrist_roll",
                  "gripper"
                ]
              },
              "target": {
                "type": "number",
                "minimum": -100,
                "maximum": 100
              },
              "title": {
                "type": "string",
                "maxLength": 36
              }
            }),
            &["robot_id", "action"],
            false,
        ),
    schema("set_studio_tab","Create or update a live Studio tab for a selected robot. Supply layout {title, widgets:[{type, label?, source?, wide?}]}. Up to 8 widgets. Types: battery, status, left_arm, right_arm, lidar, camera (source front_left/front_right/front_bottom/wrist_left/wrist_right), activity, note or check (label required), button (source drive/status/settings/images/qa/calibration). Never runs scripts or moves hardware.",json!({"robot_id":{"type":"string","maxLength":128},"layout":{"type":"object","maxProperties":2}}),&["robot_id","layout"],false),
    schema("open_workspace_panel","Open navigation, chat, Agents (llms), discovery (robots), status, cameras, lidar, images, drive, QA or calibration readiness, teleoperator, settings, packages or updates. Panels never start motion or maintenance. Teleoperator opens camera setup for the selected robot without starting video or motion. Never request secrets.",json!({"panel":{"type":"string","enum":["llms","robots","teleoperator","settings","packages","updates","navigation","chat","status","cameras","lidar","drive","images","qa","calibration"]}}),&["panel"],false),
    schema("desktop_update","Check or download a signed desktop update, or explicitly install and restart. Install requires a verified download and no active robot operations; it closes this app session. Polling downloads is reflected in the Updates panel.",json!({"action":{"type":"string","enum":["check","download","install"]}}),&["action"],false),
]
}
pub fn is_tool(name: &str) -> bool {
    tools().iter().any(|t| t["name"] == name)
}
pub fn is_read(name: &str) -> bool {
    tools()
        .iter()
        .any(|t| t["name"] == name && t["annotations"]["readOnlyHint"] == true)
}
pub async fn execute(name: &str, args: &Value) -> Result<Value, String> {
    let definition = tools()
        .into_iter()
        .find(|t| t["name"] == name)
        .ok_or("Unknown application tool")?;
    super::execution::validate_schema(&definition["inputSchema"], args)?;
    let app = super::execution::app()?;
    let string = |key: &str| args[key].as_str().unwrap_or_default().to_owned();
    match name {
        "list_packages" => packages::list_packages(app).await,
        "get_package_progress" => Ok(
            json!({"runtime":LocalSetupService::desktop_setup_progress(),"download":packages::models::package_download_status(app)?}),
        ),
        "install_package" => {
            packages::install_package(app, string("package_id"), Some(string("action")))?;
            Ok(json!({"status":"started","poll":"get_package_progress"}))
        }
        "preview_package_model" => serde_json::to_value(
            packages::models::preview_package_model(
                app,
                string("package_id"),
                string("repo_id"),
                args["revision"].as_str().map(str::to_owned),
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "download_package_model" => {
            packages::models::download_package_model(app, string("plan_id"))?;
            Ok(json!({"status":"started","poll":"get_package_progress"}))
        }
        "cancel_package_download" => {
            packages::models::cancel_package_download()?;
            Ok(json!({"status":"cancellation_requested"}))
        }
        "retry_package_download" => {
            packages::models::retry_package_download(app)?;
            Ok(json!({"status":"started","poll":"get_package_progress"}))
        }
        "remove_package_model" => {
            packages::models::remove_package_model(app, string("model_id")).await?;
            Ok(json!({"status":"removed"}))
        }
        "stop_slam_package" => {
            packages::slam::managed::shutdown().await?;
            Ok(json!({"status":"stopped"}))
        }
        "connect_slam_package" => {
            packages::slam::connect_slam_package(app, args["port"].as_u64().unwrap() as u16).await
        }
        "disconnect_slam_package" => {
            packages::slam::disconnect_slam_package(app).await?;
            Ok(json!({"status":"disconnected"}))
        }
        "open_slam_map" => {
            packages::slam::open_slam_package(app).await?;
            Ok(json!({"status":"opened"}))
        }
        "studio_controls" => {
            use tauri::Listener;
            let reply = format!("studio-reply-{}", uuid::Uuid::new_v4());
            let (send, receive) = tokio::sync::oneshot::channel();
            let listener = app.once(reply.clone(), move |event| {
                let _ = send.send(serde_json::from_str::<Value>(event.payload()).ok());
            });
            let expires = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default().as_millis() as u64 + 350;
            let result = app.emit("studio-controls", json!({"args":args,"reply":reply,"expires":expires}));
            let response = if result.is_ok() {
                tokio::time::timeout(std::time::Duration::from_millis(1500), receive)
                    .await.ok().and_then(Result::ok).flatten()
            } else { None };
            app.unlisten(listener);
            let value = response.ok_or("Studio did not acknowledge. Check state before any further motion.")?;
            if let Some(reason) = value["error"].as_str() { return Err(reason.to_string()); }
            Ok(value)
        }
        "set_studio_tab" => {
            let layout = &args["layout"];
            if !layout["title"].as_str().is_some_and(|s| (1..=36).contains(&s.trim().chars().count()))
                || !layout["widgets"].as_array().is_some_and(|v| (1..=8).contains(&v.len())) {
                return Err("Provide a short title and 1–8 widgets.".into());
            }
            app.emit("studio-tab", args).map_err(|e| e.to_string())?;
            Ok(json!({"status":"requested","title":layout["title"]}))
        }
        "open_workspace_panel" => {
            let panel = string("panel");
            app.emit("workspace-panel", &panel)
                .map_err(|e| e.to_string())?;
            Ok(json!({"status":"opened","panel":panel}))
        }
        "desktop_update" => {
            let action = string("action");
            if action == "install" {
                // Return dispatch status before the authorized install closes the process.
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                    if let Err(error) =
                        crate::desktop_updates::desktop_updates(app.clone(), action).await
                    {
                        let _ = app.emit("workspace-tool-error", error);
                    }
                });
                Ok(
                    json!({"status":"install_requested","detail":"The app will restart if installation succeeds."}),
                )
            } else {
                crate::desktop_updates::desktop_updates(app, action).await
            }
        }
        "slam_api" => {
            packages::slam::api_tool(&string("operation"), &args["parameters"], &args["data"]).await
        }
        "get_ai_connections"
        | "set_ai_default"
        | "refresh_ai_models"
        | "disconnect_ai_provider" => {
            let state = app
                .try_state::<super::DesktopWorkspace>()
                .ok_or("Native workspace is not ready")?;
            let (action, body) = match name {
                "get_ai_connections" => ("connection", None),
                "set_ai_default" => (
                    "default",
                    Some(json!({"provider":string("provider"),"model":string("model")})),
                ),
                "refresh_ai_models" => ("refresh", Some(json!({"provider":string("provider")}))),
                "disconnect_ai_provider" => {
                    ("disconnect", Some(json!({"provider":string("provider")})))
                }
                _ => unreachable!(),
            };
            let (method, path) = super::request_route("ai", action, body.as_ref())?;
            let mut request = state
                .client
                .request(method, format!("{}{}", state.origin, path))
                .header("x-vulcan-workspace", &state.robot_token)
                .bearer_auth(&state.robot_token);
            if let Some(body) = body {
                request = request.json(&body);
            }
            let response = request
                .send()
                .await
                .map_err(|_| "AI settings request failed")?;
            let ok = response.status().is_success();
            let value: Value = response
                .json()
                .await
                .map_err(|_| "Invalid AI settings response")?;
            if !ok {
                return Err(value["error"]
                    .as_str()
                    .unwrap_or("AI settings request failed")
                    .into());
            }
            Ok(value)
        }
        _ => Err("Unsupported application tool".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_has_no_duplicates_and_strict_execution_schemas() {
        let tools = tools();
        let names: std::collections::HashSet<_> =
            tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(tools.len(), names.len());
        for tool in &tools {
            assert_eq!(tool["inputSchema"]["additionalProperties"], false);
        }
        assert!(!is_read("install_package"));
        assert!(!is_read("desktop_update"));
        assert!(is_read("list_packages"));
    }
    #[test]
    fn tool_inputs_cannot_inject_shell_commands_or_arbitrary_installers() {
        let install = tools()
            .into_iter()
            .find(|t| t["name"] == "install_package")
            .unwrap();
        assert!(super::super::execution::validate_schema(
            &install["inputSchema"],
            &json!({"package_id":"lerobot","action":"install"})
        )
        .is_ok());
        assert!(super::super::execution::validate_schema(
            &install["inputSchema"],
            &json!({"package_id":"arbitrary","action":"install"})
        )
        .is_err());
        assert!(super::super::execution::validate_schema(
            &install["inputSchema"],
            &json!({"package_id":"lerobot","action":"install","command":"shell"})
        )
        .is_err());
    }
}

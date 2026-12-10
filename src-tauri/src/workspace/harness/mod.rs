//! Built-in LLM helpers. Reuses Desktop observations and SLAM; never dispatches motion.
mod visuals;
use serde_json::{json, Value};
pub const SYSTEM_PROMPT: &str = include_str!("system-prompt.txt");

fn tool(name: &str, description: &str, properties: Value, required: &[&str], read: bool) -> Value {
    json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},"annotations":{"readOnlyHint":read,"destructiveHint":false,"openWorldHint":false}})
}
pub fn tools() -> Vec<Value> {
    let robot = json!({"type":"string","minLength":1,"maxLength":200});
    let id = json!({"type":"string","minLength":1,"maxLength":100});
    vec![
        tool("get_harness_capabilities","Discover Desktop's built-in LLM visual/spatial helpers and workflow. No installation or robot motion. Includes guidance for external MCP clients.",json!({}),&[],true),
        tool("get_harness_context","Summarize actual robot observations, freshness, capabilities and optional SLAM status. Missing/stale data stays explicit. Does not capture images or move hardware.",json!({"robot_id":robot}),&["robot_id"],true),
        tool("capture_harness_camera","Capture an exact camera snapshot for visual reasoning and later annotation. Returns original image content and a visualId retained for two minutes. Requires fresh observations. No background recording.",json!({"robot_id":robot,"camera":{"type":"string","minLength":1,"maxLength":80}}),&["robot_id","camera"],false),
        tool("annotate_harness_camera","Attach suggested points/boxes to an exact visual_id returned by capture_harness_camera. Coordinates are normalized 0..1, x right/y down; boxes use top-left plus width/height. Original image bytes are unchanged; Desktop renders overlays. Never a physical destination or measured object.",json!({"robot_id":robot,"visual_id":id,"markers":{"type":"array","minItems":1,"maxItems":24,"items":{"type":"object","properties":{"kind":{"type":"string","enum":["point","box"]},"label":{"type":"string","minLength":1,"maxLength":80},"x":{"type":"number","minimum":0,"maximum":1},"y":{"type":"number","minimum":0,"maximum":1},"width":{"type":"number","exclusiveMinimum":0,"maximum":1},"height":{"type":"number","exclusiveMinimum":0,"maximum":1}},"required":["kind","label","x","y"],"additionalProperties":false}}}),&["robot_id","visual_id","markers"],false),
        tool("preview_harness_route","Ask the connected SLAM service for a route preview and display its target/waypoints. Coordinates are map-frame metres; requires fresh tracking. Associates a preview with the selected robot UI only, not verified map-to-robot calibration. Never executes movement or proves clearance.",json!({"robot_id":robot,"goal_x":{"type":"number","minimum":-10000,"maximum":10000},"goal_y":{"type":"number","minimum":-10000,"maximum":10000},"radius":{"type":"number","minimum":0.05,"maximum":2},"standoff":{"type":"number","minimum":0,"maximum":5}}),&["robot_id","goal_x","goal_y","radius","standoff"],false),
        tool("get_harness_visuals","List retained camera annotations and route previews for this robot/workspace, without image bytes. Historical previews expire after two minutes.",json!({"robot_id":robot}),&["robot_id"],true),
        tool("get_harness_visual","Retrieve one retained preview, including its original camera image if present. Historical data, not a new observation.",json!({"robot_id":robot,"visual_id":id}),&["robot_id","visual_id"],true),
        tool("clear_harness_visuals","Clear this robot's temporary camera snapshots, annotations and route previews from the current workspace.",json!({"robot_id":robot}),&["robot_id"],false),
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
fn fresh(snapshot: &Value) -> Result<(), String> {
    let c = &snapshot["connection"];
    if c["status"] != "connected"
        || !c["observationAgeSeconds"]
            .as_f64()
            .is_some_and(|n| n.is_finite() && (0.0..0.75).contains(&n))
    {
        return Err(
            "Fresh robot observations are required; reconnect or wait for telemetry".into(),
        );
    }
    Ok(())
}
fn compact_context(snapshot: &Value) -> Value {
    let c = &snapshot["connection"];
    let obs = &c["observation"];
    let t = &obs["telemetry"];
    let sensors: serde_json::Map<String, Value> = ["lidar", "imu", "battery"]
        .into_iter()
        .map(|name| {
            let summary: serde_json::Map<String, Value> = ["enabled", "healthy", "age_s", "error"]
                .into_iter()
                .filter_map(|key| t[name].get(key).map(|v| (key.into(), v.clone())))
                .collect();
            (
                name.into(),
                if summary.is_empty() {
                    Value::Null
                } else {
                    Value::Object(summary)
                },
            )
        })
        .collect();
    json!({"robotId":snapshot["robotId"],"fresh":fresh(snapshot).is_ok(),"connectionStatus":c["status"],"observationAgeSeconds":c["observationAgeSeconds"],"observationSequence":c["observationsReceived"],"protocolVersion":c["protocolVersion"],"state":obs["state"],"cameras":obs["cameras"],"capabilities":t["capabilities"],"control":t["control"],"sensorHealth":sensors,"lerobotInstalled":snapshot["lerobotInstalled"],"activeOperation":snapshot["activeOperation"],"note":"Receipt freshness does not establish synchronized camera capture or physical clearance. Missing values are unknown."})
}
pub async fn execute(
    workspace: &str,
    robot: Option<&Value>,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    let definition = tools()
        .into_iter()
        .find(|t| t["name"] == name)
        .ok_or("Unknown harness tool")?;
    super::execution::validate_schema(&definition["inputSchema"], args)?;
    if name == "get_harness_capabilities" {
        return Ok(
            json!({"builtIn":true,"schemaVersion":1,"tools":tools().iter().map(|t|t["name"].clone()).collect::<Vec<_>>(),"guidance":SYSTEM_PROMPT,"limits":{"visualTtlSeconds":visuals::TTL_SECONDS,"visualsPerWorkspace":8,"markersPerImage":24},"physicalExecution":false}),
        );
    }
    let robot = robot.ok_or("Select a robot in this workspace")?;
    let id = args["robot_id"].as_str().ok_or("robot_id is required")?;
    if robot["id"] != id {
        return Err("Robot scope mismatch".into());
    }
    let visual_id = args["visual_id"].as_str().unwrap_or_default();
    match name {
        "get_harness_visuals" => Ok(visuals::store().list(workspace, id)),
        "get_harness_visual" => visuals::store().get(workspace, id, visual_id),
        "clear_harness_visuals" => Ok(visuals::store().clear(workspace, id)),
        "annotate_harness_camera" => visuals::store().annotate(
            workspace,
            id,
            visual_id,
            visuals::markers(&args["markers"])?,
        ),
        "get_harness_context" => {
            let snapshot =
                super::execution::execute(robot, "get_robot_observations", &json!({"robot_id":id}))
                    .await?;
            let mut context = compact_context(&snapshot);
            context["slam"] = crate::packages::slam::status().await;
            context["slamRobotAssociation"] = json!("not_verified");
            Ok(context)
        }
        "capture_harness_camera" => {
            let snapshot =
                super::execution::execute(robot, "get_robot_observations", &json!({"robot_id":id}))
                    .await?;
            fresh(&snapshot)?;
            let image = super::execution::execute(
                robot,
                "get_robot_camera",
                &json!({"robot_id":id,"camera":args["camera"]}),
            )
            .await?;
            if super::ai::tool_image(&image).is_none() {
                return Err("Camera did not return a supported image".into());
            }
            Ok(visuals::store().insert(workspace,id,json!({"kind":"camera","camera":args["camera"],"jpegBase64":image["jpegBase64"],"observedAt":image["observedAt"],"baselineObservationSequence":snapshot["connection"]["observationsReceived"],"coordinateFrame":"image_normalized","markers":[],"note":"Original snapshot; markers are suggestions. Receipt time is not sensor exposure time."})))
        }
        "preview_harness_route" => {
            let before = crate::packages::slam::read_tool(&json!({})).await?;
            if before["usablePose"].is_null() {
                return Err(
                    "SLAM needs fresh tracking and a usable pose before a route preview".into(),
                );
            }
            let route=crate::packages::slam::api_tool("route",&json!({}),&json!({"goal":[args["goal_x"],args["goal_y"]],"radius":args["radius"],"standoff":args["standoff"],"supported_only":true})).await?;
            let after = crate::packages::slam::read_tool(&json!({})).await?;
            let visual = route_visual(&before, &route, &after, args)?;
            Ok(visuals::store().insert(workspace, id, visual))
        }
        _ => Err("Unknown harness tool".into()),
    }
}
fn route_visual(
    before: &Value,
    route: &Value,
    after: &Value,
    args: &Value,
) -> Result<Value, String> {
    if after["usablePose"].is_null()
        || route["fresh"] != true
        || route["preview_only"] != true
        || !before["revision"].is_u64()
        || before["revision"] != route["revision"]
        || route["revision"] != after["revision"]
        || before["sourceId"] != after["sourceId"]
    {
        return Err("SLAM changed or became stale while planning; inspect its context and request a new preview".into());
    }
    if !after["sourceId"].is_string()
        || !["x", "y"].iter().all(|key| {
            after["usablePose"][key]
                .as_f64()
                .is_some_and(|n| n.is_finite() && n.abs() < 10000.0)
        })
    {
        return Err("SLAM did not identify a map source and finite pose".into());
    }
    let path = route["path"]
        .as_array()
        .filter(|p| !p.is_empty() && p.len() <= 2048)
        .ok_or("SLAM returned no bounded route")?;
    for point in path {
        if !point.as_array().is_some_and(|p| {
            p.len() == 2
                && p.iter().all(|n| {
                    n.as_f64()
                        .is_some_and(|n| n.is_finite() && n.abs() < 10000.0)
                })
        }) {
            return Err("SLAM returned invalid waypoints".into());
        }
    }
    Ok(
        json!({"kind":"route","coordinateFrame":"map","units":"metres","mapSourceId":after["sourceId"],"mapTimeMs":after["time_ms"],"revision":after["revision"],"pose":after["usablePose"],"goal":[args["goal_x"],args["goal_y"]],"path":path,"radius":args["radius"],"standoff":args["standoff"],"robotAssociation":"not_verified","note":"SLAM route preview only. No movement sent. The selected robot is not a verified map source. No image-to-map transform is inferred."}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stale_or_unknown_observations_are_not_fresh() {
        for c in [
            json!(null),
            json!({"status":"stale","observationAgeSeconds":0}),
            json!({"status":"connected","observationAgeSeconds":2}),
            json!({"status":"connected","observationAgeSeconds":-1}),
        ] {
            assert!(fresh(&json!({"connection":c})).is_err());
        }
        assert!(
            fresh(&json!({"connection":{"status":"connected","observationAgeSeconds":0.1}}))
                .is_ok()
        );
    }
    #[test]
    fn route_requires_consistent_revision_and_fresh_evidence() {
        let status = json!({"revision":1,"sourceId":"synthetic","usablePose":{"x":0,"y":0}});
        let route = json!({"fresh":true,"preview_only":true,"revision":1,"path":[[0,0],[1,0]]});
        let result =
            route_visual(&status, &route, &status, &json!({"goal_x":1,"goal_y":0})).unwrap();
        assert_eq!(result["robotAssociation"], "not_verified");
        let mut changed = status.clone();
        changed["revision"] = json!(2);
        assert!(route_visual(&status, &route, &changed, &json!({})).is_err());
        changed = status.clone();
        changed["usablePose"] = Value::Null;
        assert!(route_visual(&status, &route, &changed, &json!({})).is_err());
    }
    #[test]
    fn tool_contracts_are_unique_and_cannot_accept_endpoints_or_execution() {
        let mut names = std::collections::HashSet::new();
        for t in tools() {
            assert!(names.insert(t["name"].as_str().unwrap().to_owned()));
            assert_eq!(t["inputSchema"]["additionalProperties"], false);
            assert!(super::super::execution::validate_schema(
                &t["inputSchema"],
                &json!({"endpoint":"http://evil","execute":true})
            )
            .is_err());
        }
        let annotation = tools()
            .into_iter()
            .find(|t| t["name"] == "annotate_harness_camera")
            .unwrap();
        let mut args = json!({"robot_id":"r","visual_id":"v","markers":[{"kind":"point","label":"target","x":0.5,"y":0.5}]});
        assert!(
            super::super::execution::validate_schema(&annotation["inputSchema"], &args).is_ok()
        );
        args["markers"][0]["url"] = json!("http://evil");
        assert!(
            super::super::execution::validate_schema(&annotation["inputSchema"], &args).is_err()
        );
        assert!(!is_read("annotate_harness_camera"));
        assert!(is_read("get_harness_visual"));
    }
}

//! One local browser, one selected robot. Only native IPC can issue a grant.
use super::*;
use axum::{extract::DefaultBodyLimit, routing::post, Json};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use uuid::Uuid;

const ORIGIN: &str = "http://localhost:3001";
struct Grant {
    key: String,
    robot: String,
    owner: String,
    expires: Instant,
    paired: bool,
}
#[derive(Clone, Default)]
pub(super) struct Companion(Arc<Mutex<Option<Grant>>>);

impl Companion {
    pub(super) fn issue(&self, owner: &str, id: Option<&str>) -> Value {
        let mut slot = self.0.lock().unwrap();
        *slot = None;
        let Some(id) = id else {
            return json!({"revoked":true});
        };
        if !registry::browser_robots(owner)
            .as_array()
            .is_some_and(|rs| {
                rs.iter()
                    .any(|r| r["id"] == id && r["bridgeId"] == "desktop-lan")
            })
        {
            return json!({"error":"Select a connected LAN robot."});
        }
        let key = Uuid::new_v4().to_string();
        *slot = Some(Grant {
            key: key.clone(),
            robot: id.into(),
            owner: owner.into(),
            expires: Instant::now() + Duration::from_secs(90),
            paired: false,
        });
        json!({"key":key})
    }
    pub(super) fn router(self, origin: String) -> Router {
        Router::new()
            .route("/companion", post(handle))
            .layer(DefaultBodyLimit::max(65536))
            .layer(axum::Extension((self, origin)))
    }
}

async fn handle(
    axum::Extension((state, origin)): axum::Extension<(Companion, String)>,
    headers: HeaderMap,
    body: String,
) -> Response {
    if headers.get("origin").and_then(|v| v.to_str().ok()) != Some(ORIGIN) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let input: Value = serde_json::from_str(&body).unwrap_or_default();
    let data = call(&state, &origin, input).await;
    (
        [
            ("access-control-allow-origin", ORIGIN),
            ("cache-control", "no-store"),
        ],
        Json(data),
    )
        .into_response()
}
async fn call(state: &Companion, origin: &str, input: Value) -> Value {
    let op = input["op"].as_str().unwrap_or_default();
    let (owner, robot) = {
        let mut slot = state.0.lock().unwrap();
        let Some(g) = slot
            .as_mut()
            .filter(|g| g.expires > Instant::now() && input["key"] == g.key)
        else {
            return json!({"error":"Pair again in Desktop."});
        };
        if op == "pair" && !g.paired {
            if let Some(expected) = input["expectedRobot"].as_str() {
                if expected != g.robot {
                    return json!({"error":"This code belongs to another robot. Select the same robot in Desktop."});
                }
            }
            g.key = Uuid::new_v4().to_string();
            g.paired = true;
            g.expires = Instant::now() + Duration::from_secs(3600);
            return json!({"key":g.key,"robot":g.robot});
        }
        if !g.paired || input["robot"] != g.robot {
            return json!({"error":"Invalid session."});
        }
        if op == "close" {
            *slot = None;
            return json!({});
        }
        (g.owner.clone(), g.robot.clone())
    };
    if matches!(op, "connection" | "chat") {
        // Reuse the provider gate. Never supply workspace tools to a companion model.
        let Ok(client) = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(330))
            .build()
        else {
            return json!({"error":"Client unavailable."});
        };
        let req = if op == "connection" {
            client.get(format!("{origin}/ai/connection"))
        } else {
            client.post(format!("{origin}/ai/chat")).json(&json!({"requestId":Uuid::new_v4().to_string(),"provider":input["provider"],"messages":input["messages"],"toolsEnabled":false}))
        };
        if let Ok(r) = req.header("x-vulcan-workspace", owner).send().await {
            if let Ok(data) = r.json::<Value>().await {
                return data;
            }
        }
        return json!({"error":"Desktop chat unavailable."});
    }
    let mut args = json!({"robot_id":robot});
    match op {
        "get_robot_observations" | "stop_robot" => {}
        "get_robot_camera" => args["camera"] = input["camera"].clone(),
        "drive_robot" | "release_robot" => {
            args["controller_id"] = input["controller_id"].clone();
            args["sequence"] = input["sequence"].clone();
            if op == "drive_robot" {
                args["duration_ms"] = json!(350);
                args["direction"] = input["direction"].clone();
                args["speed"] = json!(0.2);
            }
        }
        _ => return json!({"error":"Unsupported operation."}),
    }
    registry::browser_tool(&owner, op, &args).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn single_use_and_scoped() {
        let c = Companion::default();
        *c.0.lock().unwrap() = Some(Grant {
            key: "test".into(),
            owner: "dummy".into(),
            robot: "r".into(),
            expires: Instant::now() + Duration::from_secs(1),
            paired: false,
        });
        let pair = json!({"key":"test","op":"pair"});
        let mismatch = json!({"key":"test","op":"pair","expectedRobot":"different"});
        assert!(call(&c, "", mismatch).await["error"].is_string());
        let session = call(&c, "", pair.clone()).await;
        assert!(session["key"].is_string());
        assert!(call(&c, "", pair).await["error"].is_string());
        for (id, op) in [
            ("other", "drive_robot"),
            ("r", "start_camera_teleop"),
            ("r", "connect_robot"),
        ] {
            assert!(
                call(&c, "", json!({"key":session["key"],"robot":id,"op":op})).await["error"]
                    .is_string()
            );
        }
        c.issue("dummy", None);
        assert!(call(&c, "", session).await["error"].is_string());
    }
}

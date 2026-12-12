use super::*;
static SESSION: Mutex<String> = Mutex::const_new(String::new());
pub(super) async fn session() -> String {
    SESSION.lock().await.clone()
}
fn offline() -> Error {
    fail(
        StatusCode::SERVICE_UNAVAILABLE,
        "Cannot reach Vulcan. Check your connection and try again.",
    )
}
pub(super) async fn post(action: &str, token: &str, body: Value) -> Result<Value, Error> {
    let origin = option_env!("VULCAN_APP_ORIGIN").unwrap_or("https://app.vulcanrobotics.ai");
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| offline())?;
    let mut req = client
        .post(format!("{origin}/api/access/{action}"))
        .json(&body);
    if !token.is_empty() {
        req = req.bearer_auth(token);
    }
    let response = req.send().await.map_err(|_| offline())?;
    let status = response.status();
    let data = response.json::<Value>().await.map_err(|_| offline())?;
    if status.is_success() {
        Ok(data)
    } else {
        Err(fail(
            status,
            data["error"]
                .as_str()
                .unwrap_or("Vulcan account unavailable."),
        ))
    }
}
pub(super) async fn device(op: &str, body: &Value, agents: &[String]) -> ApiResult {
    let token = session().await;
    if op == "link" {
        let linked = post("link", "", json!({"code":body["code"],"desktop":true})).await?;
        *SESSION.lock().await = linked["token"].as_str().ok_or_else(offline)?.to_string();
        return Ok(Json(json!({"linked":true})));
    }
    if op == "logout" {
        SESSION.lock().await.clear();
        let _ = post(op, &token, json!({})).await;
        return Ok(Json(json!({"ok":true})));
    }
    if token.is_empty() {
        return Err(fail(StatusCode::UNAUTHORIZED, "Link your Vulcan account."));
    }
    let payload = match op {
        "poll" if body["enabled"] == true => json!({"agents":agents}),
        "reply" => json!({"id":body["id"],"message":body["message"]}),
        _ => json!({}),
    };
    post(op, &token, payload).await.map(Json)
}
pub(in crate::workspace) async fn claim(id: &str) -> Result<(), String> {
    let token = session().await;
    if token.is_empty() {
        return Err("Link Vulcan in Desktop agents to connect your first robot.".into());
    }
    post("robot", &token, json!({"robot":id}))
        .await
        .map(|_| ())
        .map_err(|(_, e)| {
            e.0["error"]
                .as_str()
                .unwrap_or("Could not verify your Vulcan subscription.")
                .to_owned()
        })
}

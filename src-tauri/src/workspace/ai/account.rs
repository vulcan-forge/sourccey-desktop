use super::*;
const ORIGIN: &str = match option_env!("VULCAN_APP_ORIGIN") {
    Some(url) => url,
    None => "https://app.vulcanrobotics.ai",
};
// Never hand a bearer to the webview. Scope entries by the service origin.
static SESSION: Mutex<Option<String>> = Mutex::const_new(None);
fn valid(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())
}
fn locked() -> Error {
    fail(
        StatusCode::SERVICE_UNAVAILABLE,
        "Unlock your system keyring, then try again.",
    )
}
async fn vault(change: Option<String>) -> Result<String, Error> {
    tokio::task::spawn_blocking(move || {
        let entry =
            keyring::Entry::new("ai.vulcanrobotics.desktop", ORIGIN).map_err(|_| locked())?;
        if let Some(value) = change {
            if value.is_empty() {
                match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => {}
                    Err(_) => return Err(locked()),
                }
            } else {
                entry.set_password(&value).map_err(|_| locked())?
            }
            return Ok(value);
        }
        match entry.get_password() {
            Ok(value) if valid(&value) => Ok(value),
            Ok(_) | Err(keyring::Error::NoEntry) => Ok(String::new()),
            Err(_) => Err(locked()),
        }
    })
    .await
    .map_err(|_| locked())?
}
async fn restore() -> Result<String, Error> {
    let mut state = SESSION.lock().await;
    if state.is_none() {
        *state = Some(vault(None).await?)
    }
    Ok(state.clone().unwrap_or_default())
}
pub(super) async fn session() -> String {
    restore().await.unwrap_or_default()
}
async fn forget(token: &str) -> Result<(), Error> {
    let mut state = SESSION.lock().await;
    if state.as_deref() == Some(token) {
        *state = Some(String::new());
        vault(Some(String::new())).await?;
    }
    Ok(())
}
fn offline() -> Error {
    fail(
        StatusCode::SERVICE_UNAVAILABLE,
        "Cannot reach Vulcan. Check your connection and try again.",
    )
}
pub(super) async fn post(action: &str, token: &str, body: Value) -> Result<Value, Error> {
    let group = if matches!(action, "poll" | "check" | "reply") {
        "v1/ai"
    } else {
        "access"
    };
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| offline())?;
    let mut req = client
        .post(format!("{ORIGIN}/api/{group}/{action}"))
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
pub(super) async fn device(op: &str, body: &Value, agents: &[String],models:&[Value]) -> ApiResult {
    let token = restore().await?;
    static PENDING: Mutex<String> = Mutex::const_new(String::new());
    if op == "start" {
        let started = post("start", "", json!({"desktop":true})).await?;
        *PENDING.lock().await = started["secret"].as_str().ok_or_else(offline)?.into();
        return Ok(Json(
            json!({"challenge":started["challenge"],"platform":"desktop"}),
        ));
    }
    if matches!(op, "link" | "complete") {
        let secret = PENDING.lock().await.clone();
        let linked = post(
            op,
            "",
            json!({"code":body["code"],"desktop":true,"secret":secret}),
        )
        .await?;
        if linked["waiting"] == true {
            return Ok(Json(json!({"waiting":true})));
        }
        PENDING.lock().await.clear();
        let new = linked["token"]
            .as_str()
            .filter(|s| valid(s))
            .ok_or_else(offline)?
            .to_string();
        if let Err(err) = vault(Some(new.clone())).await {
            let _ = post("logout", &new, json!({})).await;
            return Err(err);
        }
        *SESSION.lock().await = Some(new);
        if !token.is_empty() {
            let _ = post("logout", &token, json!({})).await;
        }
        return Ok(Json(json!({"linked":true})));
    }
    if op == "logout" {
        PENDING.lock().await.clear();
        let deleted = forget(&token).await;
        let _ = post(op, &token, json!({})).await;
        deleted?;
        return Ok(Json(json!({"ok":true})));
    }
    if token.is_empty() {
        return Err(fail(StatusCode::UNAUTHORIZED, "Link your Vulcan account."));
    }
    let payload = match op {
        "poll" if body["enabled"] == true => json!({"studioVision":true,"agents":agents,"codexModels":if agents.iter().any(|p|p=="codex"){models}else{&[]}}),
        "reply" => json!({"id":body["id"],"message":body["message"],
            "summaries":body["summaries"],"activity":body["activity"],"usage":body["usage"]}),
        _ => json!({}),
    };
    let result = post(op, &token, payload).await;
    if matches!(&result, Err((StatusCode::UNAUTHORIZED, _))) {
        forget(&token).await?
    }
    result.map(Json)
}
pub(in crate::workspace) async fn claim(id: &str) -> Result<(), String> {
    let token = session().await;
    if token.is_empty() {
        return Err("Open the account menu to link Vulcan for remote access. Local connections work without signing in.".into());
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

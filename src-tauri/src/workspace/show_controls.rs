//! Local Studio preview deep link. Navigation only. No hardware or agent authority.
use super::*;
use tauri::Emitter;
pub(super) fn routes(port: u16) -> Router {
    let router = Router::new();
    let Some(dir) = dirs::data_local_dir() else {
        return router;
    };
    let dir = dir.join("ai.vulcanrobotics.studio");
    if std::fs::create_dir_all(&dir).is_err()
        || std::fs::write(dir.join("preview.port"), port.to_string()).is_err()
    {
        return router;
    }
    router
        .route("/show-controls", axum::routing::post(show))
        .layer(axum::extract::DefaultBodyLimit::max(256))
}

async fn show(headers: HeaderMap, axum::Json(data): axum::Json<Value>) -> StatusCode {
    if headers.get("origin").and_then(|v| v.to_str().ok()) != Some("http://localhost:3001")
        || headers.get("x-vulcan-request").is_none_or(|v| v != "1")
    {
        return StatusCode::FORBIDDEN;
    }
    if !matches!(data["panel"].as_str(), Some("leaders" | "start"))
        || !data["robot"].as_str().is_some_and(|s| {
            !s.is_empty()
                && s.len() <= 128
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return StatusCode::BAD_REQUEST;
    }
    if let Ok(app) = execution::app() {
        if app
            .emit(
                "show-controls",
                json!({"robot":data["robot"],"panel":data["panel"]}),
            )
            .is_ok()
        {
            return StatusCode::ACCEPTED;
        }
    }
    StatusCode::SERVICE_UNAVAILABLE
}

//! Desktop-owned, text-only OpenAI-compatible loopback client.
//! A web request can select "local" but cannot supply a target or model.
use super::*;
use reqwest::{Client, Response};
const PORTS: [u16; 5] = [11434, 1234, 8080, 8000, 30000];

#[derive(Clone)]
pub(super) struct Model {
    port: u16,
    pub(super) id: String,
}

fn error(message: &str) -> Error {
    fail(StatusCode::BAD_GATEWAY, message)
}
fn client(seconds: u64) -> Result<Client, Error> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(|_| error("Cannot start local chat."))
}
fn port(body: &Value) -> Result<u16, Error> {
    body["port"]
        .as_u64()
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| PORTS.contains(p))
        .ok_or_else(|| fail(StatusCode::BAD_REQUEST, "Choose a supported local server."))
}
async fn decode(mut response: Response) -> Result<Value, Error> {
    if !response.status().is_success() {
        return Err(error(
            "Local server rejected the request. Check the server, model and context length.",
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| invalid_response())? {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err(invalid_response());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| invalid_response())
}
fn ids(value: &Value) -> Result<Vec<String>, Error> {
    let mut names: Vec<_> = value["data"]
        .as_array()
        .ok_or_else(invalid_response)?
        .iter()
        .filter_map(|m| m["id"].as_str())
        .filter(|id| {
            !id.trim().is_empty()
                && id.len() <= 256
                && !id.contains(char::is_control)
                && !id.to_ascii_lowercase().ends_with(":cloud")
                && !id.to_ascii_lowercase().ends_with("-cloud")
        })
        .take(500)
        .map(str::to_owned)
        .collect();
    names.sort();
    names.dedup();
    if names.is_empty() {
        return Err(error(
            "No local models found. Load a model in the server and refresh.",
        ));
    }
    Ok(names)
}
pub(super) async fn list(body: &Value) -> Result<Vec<String>, Error> {
    let port = port(body)?;
    let res = client(7)?
        .get(format!("http://127.0.0.1:{port}/v1/models"))
        .send()
        .await
        .map_err(|_| error("Start the selected server on this computer, then refresh."))?;
    ids(&decode(res).await?)
}
pub(super) async fn connect(body: &Value) -> Result<Model, Error> {
    let id = body["model"].as_str().ok_or_else(invalid_response)?;
    if !list(body).await?.iter().any(|name| name == id) {
        return Err(error(
            "Model unavailable. Refresh the list and choose again.",
        ));
    }
    Ok(Model {
        port: port(body)?,
        id: id.into(),
    })
}
fn reply(data: &Value) -> ApiResult {
    let message = data["choices"][0]["message"]["content"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(invalid_response)?;
    let mut reply=json!({"message":message,"tools":[]});
    let counts=super::token_counts(&data["usage"]);
    if counts.is_object(){reply["usage"]=counts;}
    Ok(Json(reply))
}
pub(super) async fn chat(model: &Model, history: &[Value], enabled: bool, context:&Value) -> ApiResult {
    let mut messages = vec![
        json!({"role":"system","content":if enabled {super::SYSTEM} else {"You are Vulcan Studio in text-only mode. You cannot see or control the robot. Never invent telemetry."}}),
    ];
    messages.extend(
        history
            .iter()
            .map(|m| json!({"role":m["role"],"content":m["content"]})),
    );
    if let Some(data)=super::tool_image(&context["image"]) {
        let last=messages.last_mut().unwrap();
        last["content"]=json!([{"type":"text","text":last["content"]},
            {"type":"image_url","image_url":{"url":format!("data:image/jpeg;base64,{data}")}}]);
    }
    let res = client(310)?
        .post(format!(
            "http://127.0.0.1:{}/v1/chat/completions",
            model.port
        ))
        .json(&json!({"model":model.id,"stream":false,"messages":messages}))
        .send()
        .await
        .map_err(|_| error("Local model unavailable or timed out. Check the server and retry."))?;
    reply(&decode(res).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_ports_and_model_ids() {
        for p in [0, 22, 443, 8790, 65536, 76970] {
            assert!(port(&json!({"port":p})).is_err())
        }
        assert_eq!(port(&json!({"port":8080})).unwrap(), 8080);
        assert_eq!(ids(&json!({"data":[{"id":"inkling"},{"id":"inkling"},{"id":"a:cloud"},{"id":"a-cloud"},{"id":"invalid\nid"}]})).unwrap(),vec!["inkling"]);
        assert!(reply(&json!({"choices":[{"message":{"tool_calls":[]}}]})).is_err());
    }
    #[tokio::test]
    async fn local_request_only_sends_text() {
        use axum::{routing::post, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let model = Model {
            port: listener.local_addr().unwrap().port(),
            id: "example".into(),
        };
        let app = Router::new().route(
            "/v1/chat/completions",
            post(|Json(input): Json<Value>| async move {
                assert_eq!(input["model"], "example");
                assert_eq!(input["messages"][1], json!({"role":"user","content":"Hi"}));
                assert!(input.get("tools").is_none());
                Json(json!({"choices":[{"message":{"content":"hello"}}]}))
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let output = chat(
            &model,
            &[json!({"role":"user","content":"Hi","extra":"omit"})],
            false, &Value::Null,
        )
        .await
        .unwrap();
        assert_eq!(output.0, json!({"message":"hello","tools":[]}));
        server.abort();
    }
}

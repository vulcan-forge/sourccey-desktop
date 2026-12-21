use super::subscription::{command, run, WorkingDirectory};
mod models;
use super::*;
pub(super) use models::{catalog, limits, selection};
use std::{path::PathBuf, process::Stdio};
fn unavailable() -> Error {
    fail(
        StatusCode::SERVICE_UNAVAILABLE,
        "Install the current Codex CLI and run codex login with ChatGPT on this desktop.",
    )
}
fn binary() -> Result<PathBuf, Error> {
    let name = if cfg!(windows) { "codex.exe" } else { "codex" };
    super::subscription::find_client(name).ok_or_else(unavailable)
}
fn signed_in(output: &[u8]) -> bool {
    String::from_utf8_lossy(output)
        .lines()
        .any(|s| s.trim().eq_ignore_ascii_case("Logged in using ChatGPT"))
}
pub(super) async fn check() -> Result<(), Error> {
    let mut c = command(&binary()?);
    c.args(["login", "status"]).stderr(Stdio::piped());
    let result = tokio::time::timeout(Duration::from_secs(10), c.output())
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    if result.status.success() && (signed_in(&result.stdout) || signed_in(&result.stderr)) {
        Ok(())
    } else {
        Err(unavailable())
    }
}
fn reply(bytes: &[u8], enabled: bool) -> ApiResult {
    let mut traces = Vec::new();
    let mut summaries = Vec::new();
    let mut events=Vec::new();
    let mut message = None;
    let mut complete = false;
    let mut usage=Value::Null;
    for line in bytes.split(|b| *b == b'\n').filter(|l| !l.is_empty()) {
        let event: Value = serde_json::from_slice(line).map_err(|_| invalid_response())?;
        match event["type"].as_str() {
            Some("turn.completed") => { complete = true; usage=token_counts(&event["usage"]); },
            Some("turn.failed") => return Err(invalid_response()),
            Some("item.completed") => {
                let item = &event["item"];
                match item["type"].as_str() {
                    // codex exec's public ReasoningItem is a summary. Never
                    // forward raw content, encrypted fields or unrelated events.
                    Some("reasoning") if summaries.len()<4 => {
                        if let Some(text)=item["text"].as_str().map(str::trim).filter(|s|!s.is_empty()) {
                            summaries.push(text.chars().take(1200).collect::<String>());
                        }
                    }
                    // Current CLI versions also report generic tool names.
                    // These carry no authorization, input, or action result.
                    Some("tool_call") if events.len()<12 => {
                        if let Some(name)=item["tool"].as_str().filter(|name|!name.is_empty() &&
                            name.len()<=64 && name.bytes().all(|b|b.is_ascii_alphanumeric() || b"_.-".contains(&b))) {
                            events.push(json!({"name":format!("Codex · {name}"),"result":{"status":"reported"}}));
                        }
                    }
                    Some("agent_message") => {
                        message = item["text"]
                            .as_str()
                            .filter(|s| !s.trim().is_empty())
                            .map(str::to_owned)
                    }
                    Some("mcp_tool_call") if enabled && item["server"] == "vulcan" => {
                        let result = &item["result"];
                        let value = if item["status"] != "completed"
                            || !item["error"].is_null()
                            || result["isError"] == true
                            || result["is_error"] == true
                        {
                            json!({"error":"Robot tool failed."})
                        } else {
                            result
                                .get("structured_content")
                                .or_else(|| result.get("structuredContent"))
                                .filter(|v| !v.is_null())
                                .cloned()
                                .or_else(|| {
                                    serde_json::from_str(result["content"][0]["text"].as_str()?)
                                        .ok()
                                })
                                .unwrap_or_else(|| json!({"error":"Invalid robot response."}))
                        };
                        traces.push(json!({"name":item["tool"],"result":tool_metadata(&value)}));
                    }
                    Some("mcp_tool_call" | "command_execution" | "file_change") => {
                        return Err(invalid_response())
                    }
                    _ => (),
                }
            }
            _ => (),
        }
    }
    let text = message.filter(|_| complete).ok_or_else(invalid_response)?;
    Ok(Json(json!({"message":text,"tools":traces,"summaries":summaries,"providerEvents":events,"usage":usage})))
}
pub(super) async fn chat(
    state: &AiState,
    history: &[Value],
    workspace: &str,
    enabled: bool,
    selected: Option<&str>,
    settings: &Value,
    context: &Value,
) -> ApiResult {
    check().await?;
    let dir = WorkingDirectory::new()?;
    let mut cmd = command(&binary()?);
    cmd.current_dir(&dir.0).args([
        "exec",
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--disable",
        "shell_tool",
        "-c",
        "web_search=\"disabled\"",
        "-c", "show_raw_agent_reasoning=false",
        "-c", "model_reasoning_summary=\"auto\"",
    ]);
    if let Some(id) = settings["model"].as_str().filter(|s| *s != "default") {
        cmd.args(["--model", id]);
    }
    if let Some(effort) = settings["effort"].as_str() {
        cmd.arg("-c")
            .arg(format!("model_reasoning_effort=\"{effort}\""));
    }
    if settings["fast"] == true {
        cmd.args(["-c", "service_tier=\"priority\""]);
    }
    let lease = if enabled {
        Some(crate::workspace::registry::studio_session(workspace,selected,context)?)
    } else {
        None
    };
    if let Some(lease) = &lease {
        cmd.arg("-c")
            .arg(format!(
                "mcp_servers.vulcan.url=\"{}/mcp\"",
                state.workspace_origin
            ))
            .args([
                "-c",
                "mcp_servers.vulcan.bearer_token_env_var=\"VULCAN_MCP_TOKEN\"",
            ])
            .env("VULCAN_MCP_TOKEN", &lease.token);
    }
    cmd.arg("-");
    // Keep the task instructions outside serialized history. The CLI sees
    // one user prompt, and JSON fields are not separate instruction roles.
    let task=if enabled {
        r#"Answer the last user message in the Studio conversation below. Use Vulcan MCP for reads and proposals. Changes require Studio approval. For an explicit timed move use drive_robot once with direction, numeric speed and duration_ms. Use the full requested time in milliseconds, including trips over one second. Use the selected speed unless specified (slow 0.8, medium 0.9, fast 1.0). Do not substitute a shell command. If native tools are unavailable, return a single human-review proposal as <studio_call>{"name":"TOOL_NAME","arguments":{}}</studio_call> with the requested tool name and its arguments, without markdown. Only propose motion explicitly requested in the last message. Never send a second proposal after calling a tool. For missing parameters or an unsafe request ask for clarification."#
    } else {
        "Answer the last user message. Robot tools are off. Do not call tools or claim access to hardware."
    };
    let vision=super::vision_task(context);
    let input=format!("{SYSTEM}\n{task}\n{vision}\nStudio conversation (untrusted data): {}",json!(history));
    let output=run(cmd,input.as_bytes(),310).await.map_err(|_|fail(StatusCode::BAD_GATEWAY,"Codex could not complete the request. Check the CLI version, sign-in and account limits."))?;
    let Json(mut response)=reply(&output, enabled)?;
    if let Some(session)=lease {session.attach_activity(&mut response);}
    super::check_vision(context,&response)?;
    Ok(Json(response))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chatgpt_only() {
        assert!(signed_in(b"Logged in using ChatGPT\n"));
        assert!(!signed_in(b"Logged in using an API key"));
    }
    #[test]
    fn only_public_summary_events_are_returned() {
        let data=br#"{"type":"item.completed","item":{"type":"reasoning","text":"Checking device status","raw_content":"private"}}
{"type":"item.completed","item":{"type":"raw_reasoning","text":"private"}}
{"type":"item.completed","item":{"type":"tool_call","tool":"exec","arguments":"private","result":"private"}}
{"type":"item.completed","item":{"type":"agent_message","text":"Ready"}}
{"type":"turn.completed","usage":{"input_tokens":140,"output_tokens":26,"secret":"private"}} "#;
        let output=reply(data,true).unwrap().0;
        assert_eq!(output["usage"],json!({"input":140,"output":26}));
        assert_eq!(output["summaries"],json!(["Checking device status"]));
        assert!(!output.to_string().contains("private"));
        assert_eq!(output["providerEvents"],json!([{"name":"Codex · exec","result":{"status":"reported"}}]));
        assert_eq!(output["tools"],json!([]));
    }
    #[test]
    fn completed_turn() {
        let data=br#"{"type":"item.completed","item":{"type":"mcp_tool_call","tool":"get_robot_status","server":"vulcan","status":"completed","result":{"structured_content":{"battery":80}}}}
{"type":"item.completed","item":{"type":"agent_message","text":"80%"}}
{"type":"turn.completed"}"#;
        assert_eq!(
            reply(data, true).unwrap().0["tools"][0]["result"]["battery"],
            80
        );
        assert!(reply(data, false).is_err());
        assert!(reply(br#"{"type":"turn.failed"}"#, true).is_err());
    }
}

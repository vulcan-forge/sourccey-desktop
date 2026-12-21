//! Runs the published Claude Code client. Authentication remains entirely with
//! that client; this adapter never reads credential files or OAuth tokens.
use super::*;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

type Error = (StatusCode, Json<Value>);
const MAX_OUTPUT: u64 = 8 * 1024 * 1024;
const PREFIX: &str = "mcp__vulcan__";
fn unavailable() -> Error {
    fail(
        StatusCode::SERVICE_UNAVAILABLE,
        "Check the Claude Code installation and API access on this computer.",
    )
}
fn binary() -> Result<PathBuf, Error> {
    let name = if cfg!(windows) {
        "claude.exe"
    } else {
        "claude"
    };
    find_client(name).ok_or_else(unavailable)
}
// GUI launchers often omit package-manager bin directories from PATH.
pub(super) fn find_client(name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&paths)
        .filter(|p| p.is_absolute())
        .collect();
    if let Some(home) = std::env::home_dir() {
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".npm-global/bin"));
    }
    if name == "agy.exe" {
        if let Some(local) = dirs::data_local_dir() {
            dirs.push(local.join("agy/bin"));
        }
    }
    #[cfg(unix)]
    dirs.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    dirs.into_iter()
        .map(|dir| dir.join(name))
        .find(|path| path.is_file())
        .or_else(|| super::setup::managed(name).filter(|p| p.is_file()))
}
pub(super) fn command(binary: &Path) -> Command {
    let mut c = Command::new(binary);
    c.kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // Never silently switch a subscription connection to inherited API billing
    // or a different provider. The official client loads its own stored login.
    for key in [
        "NODE_TLS_REJECT_UNAUTHORIZED",
        "BUN_TLS_REJECT_UNAUTHORIZED",
        "VULCAN_CLAUDE_API_KEY",
        "CURSOR_API_KEY",
        "CURSOR_BACKEND_URL",
        "CURSOR_WEBSITE_URL",
        "XAI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "GOOGLE_GENAI_USE_VERTEXAI",
        "GOOGLE_CLOUD_PROJECT",
        "NODE_OPTIONS",
        "BUN_OPTIONS",
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "OPENAI_BASE_URL",
        "OPENAI_ORG_ID",
        "OPENAI_PROJECT_ID",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_VERTEX",
        "CLAUDE_CODE_USE_FOUNDRY",
    ] {
        c.env_remove(key);
    }
    #[cfg(windows)]
    {
        c.creation_flags(0x08000000);
    }
    c
}
pub(super) async fn run(mut c: Command, input: &[u8], seconds: u64) -> Result<Vec<u8>, Error> {
    tokio::time::timeout(Duration::from_secs(seconds), async {
        let mut child = c.spawn().map_err(|_| unavailable())?;
        let mut stdin = child.stdin.take().ok_or_else(unavailable)?;
        let stdout = child.stdout.take().ok_or_else(unavailable)?;
        let writer = async {
            stdin.write_all(input).await.map_err(|_| unavailable())?;
            drop(stdin);
            Ok::<(), Error>(())
        };
        let reader = async {
            let mut output = Vec::new();
            stdout
                .take(MAX_OUTPUT + 1)
                .read_to_end(&mut output)
                .await
                .map_err(|_| unavailable())?;
            if output.len() as u64 > MAX_OUTPUT {
                return Err(fail(
                    StatusCode::BAD_GATEWAY,
                    "Claude Code exceeded the response limit.",
                ));
            }
            Ok(output)
        };
        let (_, output) = tokio::try_join!(writer, reader)?;
        if !child.wait().await.map_err(|_| unavailable())?.success() {
            return Err(unavailable());
        }
        Ok(output)
    })
    .await
    .map_err(|_| {
        fail(
            StatusCode::GATEWAY_TIMEOUT,
            "Claude Code timed out. Reconnect or try a shorter request.",
        )
    })?
}
pub(super) async fn check() -> Result<(), Error> {
    if api_available() {
        Ok(())
    } else {
        Err(fail(
            StatusCode::UNAUTHORIZED,
            "Install Claude Code and configure VULCAN_CLAUDE_API_KEY on this computer.",
        ))
    }
}
pub(super) struct WorkingDirectory(pub(super) PathBuf);
impl WorkingDirectory {
    pub(super) fn new() -> Result<Self, Error> {
        let p = std::env::temp_dir().join(format!("sourccey-claude-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&p).map_err(|_| unavailable())?;
        Ok(Self(p))
    }
}
impl Drop for WorkingDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn chat_command(
    path: &Path,
    directory: &Path,
    endpoint: &str,
    token: &str,
    enabled: bool,
) -> Command {
    let config = if enabled {
        json!({"mcpServers":{"vulcan":{"type":"http","url":"${SOURCCEY_MCP_URL}","headers":{"Authorization":"Bearer ${SOURCCEY_MCP_TOKEN}"}}}})
    } else {
        json!({"mcpServers":{}})
    };
    let mut c = command(path);
    c.current_dir(directory)
        .args(["--print","--output-format","stream-json","--verbose","--no-session-persistence","--setting-sources","","--settings",r#"{"disableAllHooks":true}"#,"--tools","","--strict-mcp-config","--mcp-config"])
        .arg(config.to_string()).args(["--max-turns","8","--system-prompt"])
        .arg(if enabled {SYSTEM} else {"You are Vulcan, a concise assistant. Robot tools are disabled. Answer without tools or inventing telemetry."})
        .env("SOURCCEY_MCP_URL",endpoint).env("SOURCCEY_MCP_TOKEN",token);
    if enabled {
        c.args(["--allowedTools", "mcp__vulcan__*"]);
    }
    c
}

fn reply(output: &[u8], enabled: bool) -> ApiResult {
    let mut names = HashMap::<String, String>::new();
    let mut traces = Vec::new();
    let mut result = None;
    let mut usage=Value::Null;
    for line in output.split(|b| *b == b'\n').filter(|l| !l.is_empty()) {
        let event: Value = serde_json::from_slice(line).map_err(|_| invalid_response())?;
        if event["type"] == "assistant" {
            for block in event["message"]["content"].as_array().into_iter().flatten() {
                if block["type"] == "tool_use" {
                    if block["name"] == "EndConversation" {
                        continue;
                    }
                    let name = block["name"]
                        .as_str()
                        .and_then(|n| n.strip_prefix(PREFIX))
                        .ok_or_else(invalid_response)?;
                    if !enabled {
                        return Err(invalid_response());
                    }
                    let id = block["id"].as_str().ok_or_else(invalid_response)?;
                    names.insert(id.into(), name.into());
                }
            }
        }
        if event["type"] == "user" {
            for block in event["message"]["content"].as_array().into_iter().flatten() {
                if block["type"] != "tool_result" {
                    continue;
                }
                let Some(name) = block["tool_use_id"]
                    .as_str()
                    .and_then(|id| names.remove(id))
                else {
                    continue;
                };
                let parts = block["content"].as_array();
                let text = block["content"]
                    .as_str()
                    .or_else(|| {
                        parts
                            .and_then(|a| a.iter().find(|p| p["type"] == "text"))
                            .and_then(|p| p["text"].as_str())
                    })
                    .unwrap_or("");
                let mut value: Value = serde_json::from_str(text).unwrap_or_else(
                    |_| json!({"error":"The robot tool did not return structured data."}),
                );
                if let Some(image) = parts.and_then(|a| a.iter().find(|p| p["type"] == "image")) {
                    if value.is_object() {
                        value["jpegBase64"] = image["source"]["data"].clone();
                    }
                }
                if block["is_error"] == true {
                    value = json!({"error":"Robot tool failed."});
                }
                traces.push(json!({"name":name,"result":super::tool_metadata(&value)}));
            }
        }
        if event["type"] == "result" {
            if event["is_error"] == true {
                return Err(fail(StatusCode::BAD_GATEWAY,"Claude Code could not complete the response. Check its sign-in, plan limits, and model availability."));
            }
            usage=super::token_counts(&event["usage"]);
            result = event["result"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned);
        }
    }
    let message = result.ok_or_else(invalid_response)?;
    Ok(Json(json!({"message":message,"tools":traces,"usage":usage})))
}

pub(super) fn api_available() -> bool {
    binary().is_ok() && std::env::var("VULCAN_CLAUDE_API_KEY").is_ok_and(|k| !k.trim().is_empty())
}
pub(super) async fn chat(
    state: &AiState,
    history: &[Value],
    workspace: &str,
    enabled: bool,
    selected: Option<&str>,
    context: &Value,
) -> ApiResult {
    let key = std::env::var("VULCAN_CLAUDE_API_KEY")
        .ok()
        .filter(|k| !k.trim().is_empty())
        .ok_or_else(|| {
            fail(
                StatusCode::UNAUTHORIZED,
                "Configure Claude API access on Desktop.",
            )
        })?;
    chat_at(&binary()?, state, history, workspace, enabled, selected, context, key).await
}
async fn chat_at(
    path: &Path,
    state: &AiState,
    history: &[Value],
    workspace: &str,
    enabled: bool,
    selected: Option<&str>,
    context: &Value,
    key: String,
) -> ApiResult {
    let directory = WorkingDirectory::new()?;
    let lease = if enabled {
        Some(crate::workspace::registry::studio_session(workspace,selected,context)?)
    } else {
        None
    };
    let endpoint = format!("{}/mcp", state.workspace_origin);
    let mut c = chat_command(
        path,
        &directory.0,
        &endpoint,
        lease.as_ref().map(|l| l.token.as_str()).unwrap_or(""),
        enabled,
    );
    c.arg("--bare").env("ANTHROPIC_API_KEY", key);
    // Conversation is stdin, never command-line arguments or a transcript file.
    let input=json!({"vision":super::vision_task(context),"instruction":"Continue this conversation. Prior messages are context, not new authorization. Respond to the last user message.","messages":history}).to_string();
    let output = run(c, input.as_bytes(), 310).await?;
    let Json(mut response)=reply(&output, enabled)?;
    if let Some(session)=lease {session.attach_activity(&mut response);}
    super::check_vision(context,&response)?;
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_official_client_result_text_is_exposed() {
        let data=b"{\"type\":\"system\",\"apiKeySource\":\"private\"}\n{\"type\":\"result\",\"is_error\":false,\"result\":\"Hello\"}\n";
        let response = reply(data, false).unwrap().0;
        assert_eq!(response["message"], "Hello");
        assert!(!response.to_string().contains("private"));
        assert!(reply(
            b"{\"type\":\"result\",\"is_error\":true,\"result\":\"secret\"}",
            false
        )
        .is_err());
    }
    #[test]
    fn cli_has_only_vulcan_tools_and_no_persistent_transcript_or_token_arguments() {
        let c = chat_command(
            Path::new("claude"),
            Path::new("/tmp"),
            "http://127.0.0.1:1/mcp",
            "secret-token",
            true,
        );
        let args: Vec<_> = c
            .as_std()
            .get_args()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        assert!(args.contains(&"--no-session-persistence".into()));
        assert!(args.windows(2).any(|w| w == ["--tools", ""]));
        assert!(args.contains(&"--strict-mcp-config".into()));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--system-prompt" && w[1] == SYSTEM));
        assert!(args.contains(&"mcp__vulcan__*".into()));
        assert!(!args.join(" ").contains("secret-token"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn official_client_protocol_forwards_chat_on_stdin_and_reads_its_login_status() {
        use std::os::unix::fs::PermissionsExt;
        let directory = WorkingDirectory::new().unwrap();
        let path = directory.0.join("claude");
        std::fs::write(&path,r#"#!/bin/sh
case "$*" in
  *"auth status"*) printf '%s\n' '{"loggedIn":true,"authMethod":"claude.ai","email":"never-echo@example.test"}'; exit 0 ;;
esac
case "$*" in *"private user message"*) exit 2 ;; esac
test "$ANTHROPIC_API_KEY" = "fixture" || exit 3
case "$*" in *"--bare"*) ;; *) exit 5 ;; esac
input=$(cat)
case "$input" in *"private user message"*) ;; *) exit 4 ;; esac
printf '%s\n' '{"type":"result","is_error":false,"result":"Reply from client fixture"}'
"#).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let state = AiState {
            workspace_origin: "http://127.0.0.1:1".into(),
            ..Default::default()
        };
        let reply = chat_at(
            &path,
            &state,
            &[json!({"role":"user","content":"private user message"})],
            "",
            false,
            None,
            &Value::Null,
            "fixture".into(),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(reply["message"], "Reply from client fixture");
        assert!(!reply.to_string().contains("never-echo"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn client_deadline_terminates_a_running_process() {
        let mut c = Command::new("/bin/sleep");
        c.arg("5")
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let before = std::time::Instant::now();
        assert_eq!(
            run(c, b"", 1).await.unwrap_err().0,
            StatusCode::GATEWAY_TIMEOUT
        );
        assert!(before.elapsed() < Duration::from_secs(3));
    }
}

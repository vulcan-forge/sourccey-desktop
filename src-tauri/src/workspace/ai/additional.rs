//! Local text agents. Neither client receives a robot token or a tool lease.
use super::*;
use std::{process::Stdio, time::Duration};

fn client(provider: &str) -> Result<tokio::process::Command, Error> {
    if !matches!(provider, "grok" | "antigravity") {
        return Err(invalid_response());
    }
    let path = setup::client(provider, &setup::name(provider)).ok_or_else(|| {
        fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Install this provider in Agents.",
        )
    })?;
    let mut c = subscription::command(&path);
    if provider == "grok" {
        c.arg(path.with_file_name("studio.mjs"));
    }
    Ok(c)
}

pub(super) async fn check(provider: &str) -> Result<(), Error> {
    let mut c = client(provider)?;
    let directory = subscription::WorkingDirectory::new()?;
    c.current_dir(&directory.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    if provider == "grok" {
        c.arg("probe");
    } else {
        c.args(["login", "--status"]);
    }
    match tokio::time::timeout(Duration::from_secs(12), c.status()).await {
        Ok(Ok(code)) if code.success() => Ok(()),
        _ => Err(fail(
            StatusCode::UNAUTHORIZED,
            "Finish sign-in in Agents and reconnect.",
        )),
    }
}

const DENY: &str = r#"{"agentMode":"","toolPermission":"strict","permissions":{"deny":["command(*)","read_file(*)","write_file(*)","read_url(*)","execute_url(*)","mcp(*)"]}}"#;
pub(super) async fn chat(provider: &str, history: &[Value], enabled: bool) -> ApiResult {
    check(provider).await?;
    let directory = subscription::WorkingDirectory::new()?;
    let mut c = client(provider)?;
    c.current_dir(&directory.0);
    if provider == "grok" {
        c.arg("chat");
    } else {
        c.args([
            "--no-server",
            "--disable-slash-commands",
            "--settings",
            DENY,
            "--output-format",
            "stream-json",
            "--input-format",
            "stream-json",
        ]);
    }
    let input=json!({"instruction":if enabled {super::SYSTEM} else {"Answer the final message. You have no robot access. Never claim to have observed or controlled a robot."},"messages":history}).to_string();
    let input = if provider == "antigravity" {
        json!({"event":"user","message":{"content":input}}).to_string() + "\n"
    } else {
        input
    };
    let bytes = subscription::run(c, input.as_bytes(), 310)
        .await
        .map_err(|_| {
            fail(
                StatusCode::BAD_GATEWAY,
                "The agent did not respond. Check sign-in and plan access in Agents.",
            )
        })?;
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| invalid_response())?
        .trim();
    let result;
    let text = if provider == "antigravity" {
        result = agy_result(text)?;
        result.trim()
    } else {
        text
    };
    if text.is_empty() {
        return Err(invalid_response());
    }
    Ok(Json(json!({"message":text,"tools":[]})))
}

fn agy_result(output: &str) -> Result<String, Error> {
    for line in output.lines().rev() {
        let event: Value = serde_json::from_str(line).map_err(|_| invalid_response())?;
        if event["event"] == "result" {
            if event["result"]["status"] != "SUCCESS" {
                return Err(invalid_response());
            }
            return event["result"]["response"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(invalid_response);
        }
    }
    Err(invalid_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_final_success() {
        let valid = r#"{"event":"result","result":{"status":"SUCCESS","response":"answer"}}"#;
        assert_eq!(agy_result(&format!("{{}}\n{valid}\n")).unwrap(), "answer");
        assert!(agy_result(&valid.replace("SUCCESS", "ERROR")).is_err());
        assert!(agy_result("{}").is_err());
    }
    #[test]
    fn text_only() {
        assert!(client("codex").is_err());
        let settings: Value = serde_json::from_str(DENY).unwrap();
        for tool in [
            "command",
            "read_file",
            "write_file",
            "mcp",
            "read_url",
            "execute_url",
        ] {
            assert!(settings["permissions"]["deny"]
                .as_array()
                .unwrap()
                .contains(&json!(format!("{tool}(*)"))));
        }
    }
}

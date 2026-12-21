use super::*;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

pub(super) fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 120
        && !s.starts_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-:/".contains(&b))
}
fn models(items: &[Value]) -> Vec<Value> {
    let mut result = Vec::new();
    for m in items.iter().filter(|m| m["hidden"] != true).take(80) {
        let Some(id) = m["model"].as_str().filter(|id| valid_id(id)) else {
            continue;
        };
        let name = m["displayName"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 120)
            .unwrap_or(id);
        let efforts: Vec<_> = m["supportedReasoningEfforts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|r| r["reasoningEffort"].as_str())
            .filter(|e| !e.is_empty() && e.len() < 24 && e.bytes().all(|c| c.is_ascii_lowercase()))
            .take(16)
            .collect();
        let effort = m["defaultReasoningEffort"]
            .as_str()
            .filter(|e| efforts.contains(e))
            .or_else(|| efforts.first().copied());
        let fast = m["serviceTiers"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|t| t["id"] == "priority" || t["id"] == "fast")
            || m["additionalSpeedTiers"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|v| v == "fast");
        result.push(json!({"id":id,"name":name,"efforts":efforts,"defaultEffort":effort,"supportsFast":fast,"recommended":m["isDefault"]==true}));
    }
    result.sort_by_key(|m| m["recommended"] != true);
    result
}

// Only query public model capabilities. Never load user config or tokens into the UI.
pub(in crate::workspace::ai) async fn catalog() -> Vec<Value> {
    tokio::time::timeout(Duration::from_secs(9), read_catalog(false))
        .await
        .ok()
        .flatten()
        .unwrap_or_default()
}
pub(in crate::workspace::ai) async fn limits() -> Vec<Value> {
    tokio::time::timeout(Duration::from_secs(9),read_catalog(true)).await.ok().flatten().unwrap_or_default()
}

fn windows(result:&Value)->Vec<Value>{
    let codex=&result["rateLimitsByLimitId"]["codex"];
    let plan=if codex.is_object(){codex}else{&result["rateLimits"]};
    ["primary","secondary"].into_iter().filter_map(|k|{
        let w=&plan[k];
        let used=w["usedPercent"].as_u64()?;
        let minutes=w["windowDurationMins"].as_u64()?;
        (minutes>0 && used<=100).then(||json!({"used":used,"minutes":minutes,"reset":w["resetsAt"].as_u64()}))
    }).collect()
}

#[test]
fn plan_usage_is_numeric_only(){
    assert_eq!(windows(&json!({"rateLimits":{"primary":{"usedPercent":24,"windowDurationMins":300,"secret":"hidden"},"secondary":{"usedPercent":-1}}})),
        vec![json!({"used":24,"minutes":300,"reset":null})]);
}
async fn read_catalog(usage:bool) -> Option<Vec<Value>> {
    let dir = WorkingDirectory::new().ok()?;
    let mut cmd = command(&binary().ok()?);
    let mut child = cmd
        .current_dir(&dir.0)
        .args(["app-server", "--stdio"])
        .spawn()
        .ok()?;
    let mut out = BufReader::new(child.stdout.take()?.take(4 * 1024 * 1024)).lines();
    let mut input = child.stdin.take()?;
    let mut list = Vec::new();
    let mut cursor = Value::Null;
    for id in 1..=6 {
        let request = if id == 1 {
            json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"vulcan_studio","title":"Vulcan Studio","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}}})
        } else if usage {
            json!({"id":id,"method":"account/rateLimits/read"})
        } else {
            json!({"id":id,"method":"model/list","params":{"includeHidden":false,"cursor":cursor}})
        };
        input
            .write_all(format!("{request}\n").as_bytes())
            .await
            .ok()?;
        loop {
            let event: Value = serde_json::from_str(&out.next_line().await.ok()??).ok()?;
            if event["id"] != id {
                continue;
            }
            if !event["error"].is_null() {
                return None;
            }
            if id == 1 {
                input
                    .write_all(b"{\"method\":\"initialized\",\"params\":{}}\n")
                    .await
                    .ok()?;
            } else if usage {
                return Some(windows(&event["result"]));
            } else {
                list.extend(event["result"]["data"].as_array()?.iter().cloned());
                cursor = event["result"]["nextCursor"].clone();
                if !cursor.is_string() {
                    return Some(models(&list));
                }
            }
            break;
        }
    }
    Some(models(&list))
}

pub(in crate::workspace::ai) fn selection(
    models: &[Value],
    request: &Value,
) -> Result<Value, Error> {
    let id = request["model"].as_str().unwrap_or("default");
    let reject = || {
        fail(
            StatusCode::BAD_REQUEST,
            "Codex settings unavailable. Refresh models and choose again.",
        )
    };
    if models.is_empty()
        && id == "default"
        && request["effort"].is_null()
        && request["fast"] != true
    {
        return Ok(json!({"model":"default","fast":false}));
    }
    let m = if id == "default" {
        models.first()
    } else {
        models.iter().find(|m| m["id"] == id)
    }
    .ok_or_else(reject)?;
    let effort = if request["effort"].is_null() {
        &m["defaultEffort"]
    } else {
        &request["effort"]
    };
    let fast = request["fast"] == true;
    if (fast && m["supportsFast"] != true)
        || (!effort.is_null() && !m["efforts"].as_array().is_some_and(|a| a.contains(effort)))
    {
        return Err(reject());
    }
    Ok(json!({"model":m["id"],"effort":effort,"fast":fast}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_restricts_per_model_settings() {
        let data = json!([{"model":"basic"},{"model":"special","displayName":"Special","isDefault":true,"serviceTiers":[{"id":"priority"}],"supportedReasoningEfforts":[{"reasoningEffort":"high"}],"defaultReasoningEffort":"high"},{"model":"--bad"}]);
        let list = models(data.as_array().unwrap());
        assert_eq!(list.len(), 2);
        assert_eq!(
            selection(&list, &json!({})).unwrap(),
            json!({"model":"special","effort":"high","fast":false})
        );
        assert!(selection(&list, &json!({"model":"special","fast":true})).is_ok());
        assert!(selection(&list, &json!({"model":"basic","fast":true})).is_err());
        assert!(selection(&list, &json!({"model":"special","effort":"invalid"})).is_err());
        assert!(selection(&list, &json!({"model":"unknown"})).is_err());
    }
    #[tokio::test]
    #[ignore = "uses locally installed Codex for a metadata-only query"]
    async fn installed_catalog() {
        let list = catalog().await;
        assert!(!list.is_empty());
        println!("{} models; first {}", list.len(), list[0]["id"]);
    }
}

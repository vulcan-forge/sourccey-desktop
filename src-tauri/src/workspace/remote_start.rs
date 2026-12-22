//! Native-only operations. No agent, web relay or generic tool can execute SSH.
pub(super) mod audio;
use super::*;
use russh::{
    client,
    keys::{HashAlg, PublicKeyOrCertificate},
    ChannelMsg,
};
use sha2::{Digest, Sha256};

use std::net::Ipv4Addr;

fn credential(ip: Ipv4Addr, id: &str) -> Result<keyring::Entry, String> {
    let robot = format!("{:x}", Sha256::digest(id.as_bytes()));
    keyring::Entry::new("ai.vulcanrobotics.studio.ssh", &format!("{ip}-{robot}"))
        .map_err(|_| "Unlock the system credential store.".into())
}

fn load(ip: Ipv4Addr, id: &str) -> Result<Option<Value>, String> {
    match credential(ip, id)?.get_password() {
        Ok(data) => serde_json::from_str(&data)
            .map(Some)
            .map_err(|_| "Reset SSH settings.".into()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Unlock the system credential store.".into()),
    }
}

fn username(value: &str) -> Result<&str, String> {
    if value.is_empty()
        || value.len() > 64
        || value.starts_with('-')
        || !value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err("Check the username.".into());
    }
    Ok(value)
}

struct Host(tokio::sync::oneshot::Sender<russh::keys::PublicKey>);
struct HostCheck(Option<Host>);
impl client::Handler for HostCheck {
    type Error = russh::Error;
    async fn check_server_key(
        &mut self,
        server: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = server else {
            return Ok(false);
        };
        // Only negotiate once. No authentication until the caller verifies this key.
        Ok(self
            .0
            .take()
            .is_some_and(|host| host.0.send(key.clone()).is_ok()))
    }
}

type Session = client::Handle<HostCheck>;
async fn login(
    ip: Ipv4Addr,
    user: &str,
    password: &str,
    pin: &str,
) -> Result<Result<(Session, String), String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let config = client::Config {
        inactivity_timeout: Some(Duration::from_secs(35)),
        ..Default::default()
    };
    let mut session = tokio::time::timeout(
        Duration::from_secs(8),
        client::connect(
            std::sync::Arc::new(config),
            (ip, 22),
            HostCheck(Some(Host(tx))),
        ),
    )
    .await
    .map_err(|_| "SSH timed out.")?
    .map_err(|_| "SSH unavailable.")?;
    let key = rx.await.map_err(|_| "Missing host key.")?;
    let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
    let known = russh::keys::check_known_hosts(&ip.to_string(), 22, &key)
        .map_err(|_| "Check the trusted SSH host key.")?;
    if !pin.is_empty() && pin != fingerprint {
        return Err("Host key changed. Verify this robot.".into());
    }
    if !known && pin.is_empty() {
        return Ok(Err(fingerprint));
    }
    let auth = tokio::time::timeout(
        Duration::from_secs(8),
        session.authenticate_password(username(user)?, password),
    )
    .await
    .map_err(|_| "SSH timed out.")?
    .map_err(|_| "SSH login failed.")?;
    if !auth.success() {
        return Err("Check username and password.".into());
    }
    Ok(Ok((session, fingerprint)))
}
async fn run(session: Session, start: bool) -> Result<Value, String> {
    tokio::time::timeout(Duration::from_secs(if start { 28 } else { 8 }), async {
        let mut channel = session
            .channel_open_session()
            .await
            .map_err(|_| "SSH channel unavailable.")?;
        let cmd = if start {
            "robot-control start --json"
        } else {
            "robot-control status --json"
        };
        channel
            .exec(true, cmd)
            .await
            .map_err(|_| "Robot control unavailable.")?;
        let mut output = Vec::new();
        let mut success = false;
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => {
                    if output.len() + data.len() > 65536 {
                        return Err("Unexpected robot status.".into());
                    }
                    output.extend_from_slice(&data);
                }
                ChannelMsg::ExitStatus { exit_status } => success = exit_status == 0,
                _ => {}
            }
        }
        let result: Value =
            serde_json::from_slice(&output).map_err(|_| "Check robot-control on the robot.")?;
        if !success
            || result.get("actions_enabled").is_none()
            || (start && result["actions_enabled"] != true)
        {
            return Err("Check robot status.".into());
        }
        Ok(json!({"accepted":true}))
    })
    .await
    .map_err(|_| "Check robot status.")?
}

// Diagnostic data stays in the native process. Only fixed categories for
// the recorded stop reach the UI. No user text is interpolated into SSH.
fn motor_summary(output: &[u8], failure_ms: u64) -> &'static str {
    let mut fallback = "No matching motor error in the accessible service log.";
    for line in String::from_utf8_lossy(output).lines().rev() {
        let Some(stamp) = line.split_whitespace().next().and_then(|s| s.split('.').next())
            .and_then(|s| s.parse::<u64>().ok()) else { continue };
        if stamp.abs_diff(failure_ms / 1000) > 4 { continue; }
        let line = line.to_ascii_lowercase();
        if line.contains("error sending action") || line.contains("status packet error") {
            if line.contains("torque") { return "Motor torque synchronization error near the stop."; }
            if line.contains("sync_read / sync_write") {
                return "The motor bus reported a status packet error near the stop.";
            }
            if line.contains("sync_read") || line.contains("syncread") || line.contains("present_position") ||
               line.contains("failed to read") { return "Motor position read failed near the stop."; }
            if line.contains("sync_write") || line.contains("syncwrite") || line.contains("goal_position") ||
               line.contains("failed to write") { return "Motor write failed near the stop."; }
            if line.contains("not connected") || line.contains("disconnected") { return "Motor connection lost near the stop."; }
            if line.contains("timeout") || line.contains("no status packet") { return "Motor bus timed out near the stop."; }
            if line.contains("calibrat") { return "Calibration error near the stop."; }
            if line.contains("numpy") || line.contains("attribute") || line.contains("argument") ||
               line.contains("index") || line.contains("is not defined") { return "Robot driver software exception near the stop."; }
            fallback = "The driver reported a motor command error without a recognized cause.";
        }
    }
    fallback
}

async fn motor_log(session: Session, failure_ms: u64) -> Result<Value, String> {
    const READ: &str = "journalctl -q -b -u sourccey-host.service --since='45 minutes ago' --no-pager -o short-unix -n 60 --grep='Error sending action|Status packet error'";
    tokio::time::timeout(Duration::from_secs(8), async {
        let mut channel = session.channel_open_session().await.map_err(|_| "SSH channel unavailable.")?;
        channel.exec(true, READ).await.map_err(|_| "Cannot read the motor log.")?;
        let mut output = Vec::new();
        let mut success = false;
        while let Some(message) = channel.wait().await {
            match message {
                ChannelMsg::Data { data } => {
                    if output.len() + data.len() > 65536 { return Err("Motor log too large.".into()); }
                    output.extend_from_slice(&data);
                }
                ChannelMsg::ExitStatus { exit_status } => success = exit_status == 0,
                _ => {}
            }
        }
        if !success { return Err("No matching service log available to this account.".into()); }
        Ok(json!({"summary":motor_summary(&output, failure_ms)}))
    }).await.map_err(|_| "Motor log request timed out.")?
}

pub(super) async fn settings(token: &str, body: Value) -> Result<Value, String> {
    let id = body["robot"].as_str().ok_or("Select a robot.")?.to_owned();
    let ip = body["ip"]
        .as_str()
        .and_then(|s| s.parse::<Ipv4Addr>().ok())
        .filter(|ip| ip.is_private())
        .ok_or("Select a LAN robot.")?;
    let saved_id = id.clone();
    let old = tokio::task::spawn_blocking(move || load(ip, &saved_id))
        .await
        .map_err(|_| "SSH unavailable.")??;
    if body["op"] == "info" {
        return Ok(
            json!({"saved":old.is_some(),"user":old.as_ref().and_then(|o|o["user"].as_str()).unwrap_or("sourccey")}),
        );
    }
    if body["op"] == "forget" {
        if old.is_some() {
            tokio::task::spawn_blocking(move || {
                credential(ip, &id)?
                    .delete_credential()
                    .map_err(|_| "Could not forget password.".to_string())
            })
            .await
            .map_err(|_| "SSH unavailable.")??;
        }
        return Ok(json!({"saved":false,"user":"sourccey"}));
    }
    let snapshot =
        registry::browser_tool(token, "get_robot_observations", &json!({"robot_id":id})).await;
    if snapshot["executionTransport"] != true
        || snapshot["reportedRobot"]["ipAddress"] != ip.to_string()
        || snapshot["connection"]["ipAddress"] != ip.to_string()
    {
        return Err("Reconnect this robot.".into());
    }
    if body["op"] == "motor_log" {
        check(&snapshot, &ip.to_string()).map_err(|_| "Wait for a connected, idle robot with actions off.")?;
        let host = &snapshot["connection"]["hostControl"];
        if !host["error"].as_str().is_some_and(|s| s.starts_with("Robot rejected command")) {
            return Err("No active command rejection.".into());
        }
        let failure = host["log"].as_array().and_then(|events| events.iter().rev()
            .find(|entry| entry["event"] == "control.error")).and_then(|entry| entry["at"].as_u64())
            .ok_or("No timestamp for the control error.")?;
        let saved = old.ok_or("No saved robot login. See Robot settings.")?;
        let pin = saved["pin"].as_str().filter(|p| !p.is_empty()).ok_or("Verify the saved robot login.")?;
        let (session, _) = login(ip, saved["user"].as_str().unwrap_or(""),
            saved["password"].as_str().unwrap_or(""), pin).await?.map_err(|_| "Check the saved host key.")?;
        return motor_log(session, failure).await;
    }
    if body["op"] != "save" {
        return Err("Unknown SSH setting.".into());
    }
    let user = username(body["user"].as_str().unwrap_or(""))?;
    let password = body["password"]
        .as_str()
        .filter(|p| !p.is_empty() && p.len() <= 512 && !p.contains('\0'))
        .ok_or("Enter a password.")?;
    let pin = old
        .as_ref()
        .and_then(|v| v["pin"].as_str())
        .or_else(|| body["pin"].as_str())
        .unwrap_or("");
    let (session, pin) = match login(ip, user, password, pin).await? {
        Ok(v) => v,
        Err(fingerprint) => return Ok(json!({"verify":fingerprint})),
    };
    run(session, false).await?;
    let secret = json!({"user":user,"password":password,"pin":pin}).to_string();
    tokio::task::spawn_blocking(move || {
        credential(ip, &id)?
            .set_password(&secret)
            .map_err(|_| "Cannot save password.".to_string())
    })
    .await
    .map_err(|_| "SSH unavailable.")??;
    Ok(json!({"saved":true,"user":user}))
}

use std::process::Stdio;
fn check(snapshot: &Value, expected_ip: &str) -> Result<Ipv4Addr, String> {
    let c = &snapshot["connection"];
    let host = &c["hostControl"];
    let ip = expected_ip
        .parse::<Ipv4Addr>()
        .map_err(|_| "Invalid robot address")?;
    if !ip.is_private()
        || snapshot["executionTransport"] != true
        || snapshot["reportedRobot"]["ipAddress"] != expected_ip
        || c["ipAddress"] != expected_ip
        || c["status"] != "connected"
        || !c["observationAgeSeconds"]
            .as_f64()
            .is_some_and(|v| (0.0..0.75).contains(&v))
        || host["actions_enabled"] != false
        || !host["owner"].is_null()
        || !snapshot["activeOperation"].is_null()
    {
        return Err("Start requires a fresh, idle LAN robot with actions off.".into());
    }
    Ok(ip)
}

pub(super) async fn start(token: &str, body: &Value) -> Result<Value, String> {
    static START: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = START
        .try_lock()
        .map_err(|_| "Another start request is pending.")?;
    let id = body["robot"].as_str().ok_or("Select a robot first.")?;
    if body["confirmed"] != true {
        return Err("Confirm startup first.".into());
    }
    let snapshot =
        registry::browser_tool(token, "get_robot_observations", &json!({"robot_id":id})).await;
    let ip = check(&snapshot, body["ip"].as_str().unwrap_or_default())?;
    if camera_teleop::occupied(id).await {
        return Err("Stop Teleoperator first.".into());
    }
    let robot = id.to_owned();
    let credentials = tokio::task::spawn_blocking(move || load(ip, &robot))
        .await
        .map_err(|_| "SSH unavailable.")??;
    if let Some(saved) = credentials {
        let pin = saved["pin"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("Check SSH settings.")?;
        let (session, _) = login(
            ip,
            saved["user"].as_str().unwrap_or(""),
            saved["password"].as_str().unwrap_or(""),
            pin,
        )
        .await?
        .map_err(|_| "Check SSH settings.")?;
        let latest =
            registry::browser_tool(token, "get_robot_observations", &json!({"robot_id":id})).await;
        check(&latest, &ip.to_string())?;
        if camera_teleop::occupied(id).await {
            return Err("Stop Teleoperator first.".into());
        }
        return run(session, true).await;
    }
    // Existing key-based OpenSSH fallback.
    let mut cmd = tokio::process::Command::new("ssh");
    cmd.args([
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=5",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "ForwardAgent=no",
        "-o",
        "ConnectionAttempts=1",
    ])
    .arg(format!("sourccey@{ip}"))
    .arg("robot-control start --json")
    .stdin(Stdio::null())
    .kill_on_drop(true);
    crate::utils::windows_process::configure_tokio_command(&mut cmd);
    let output = tokio::time::timeout(Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| "Start timed out. Check the robot before retrying.")?
        .map_err(|_| "Set up SSH to start.")?;
    if output.status.code() == Some(255) {
        return Err("Set up SSH to start.".into());
    }
    let result: Value = serde_json::from_slice(&output.stdout).unwrap_or_default();
    if !output.status.success() || result["actions_enabled"] != true {
        return Err("Start was not confirmed. Check the robot screen and live status.".into());
    }
    Ok(json!({"accepted":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn motor_summary_filters_time_and_device_text() {
        let log = b"100.55 Error sending action: failed to read Present_Position\n130.1 Error sending action: torque private details";
        assert_eq!(motor_summary(log,100000), "Motor position read failed near the stop.");
        assert_eq!(motor_summary(log,130000), "Motor torque synchronization error near the stop.");
        assert!(motor_summary(log,200000).starts_with("No matching"));
    }
    #[test]
    fn requires_matching_idle_private_robot() {
        let ip = "192.168.1.141";
        let mut v = json!({"executionTransport":true,"reportedRobot":{"ipAddress":ip},
            "connection":{"ipAddress":ip,"status":"connected","observationAgeSeconds":0.1,
            "hostControl":{"actions_enabled":false,"owner":null}}});
        assert!(check(&v, ip).is_ok());
        for wrong in ["192.168.1.142", "127.0.0.1", "8.8.8.8", "-o", ""] {
            assert!(check(&v, wrong).is_err());
        }
        for (field, value) in [
            ("observationAgeSeconds", json!(1)),
            ("status", json!("stale")),
            (
                "hostControl",
                json!({"actions_enabled":false,"owner":"cloud"}),
            ),
            ("hostControl", json!({"actions_enabled":true})),
        ] {
            let mut changed = v.clone();
            changed["connection"][field] = value;
            assert!(check(&changed, ip).is_err());
        }
        v["activeOperation"] = json!("teleop");
        assert!(check(&v, ip).is_err());
    }
}

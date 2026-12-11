use serde_json::{json, Value};

/// Verify the local service's documented adapter address against the native
/// observation connection. This is source provenance, not physical calibration
/// or cryptographic hardware identity. Historical/replayed input cannot pass.
pub(super) fn verify(robot: &Value, snapshot: &Value, slam: &Value) -> Result<Value, String> {
    if robot["bridgeId"] != "desktop-lan"
        || snapshot["robotId"] != robot["id"]
        || snapshot["connection"]["ipAddress"] != robot["ipAddress"]
    {
        return Err("Connect the selected robot through its native LAN observation link.".into());
    }
    super::fresh(snapshot)?;
    let address = robot["ipAddress"].as_str()
        .and_then(|s| s.parse::<std::net::Ipv4Addr>().ok())
        .filter(|ip| ip.is_private()).ok_or("The selected robot needs a private LAN address.")?;
    let source = slam["sourceRobotAddress"].as_str()
        .and_then(|s| s.parse::<std::net::Ipv4Addr>().ok())
        .ok_or("SLAM has no recognized live robot source. Use the Inkling adapter for the selected robot.")?;
    if address != source {
        return Err("SLAM is receiving a different robot. Connect the selected robot's SLAM session.".into());
    }
    if slam["age_basis"] != "acquisition" {
        return Err("SLAM must report live acquisition freshness to verify this robot. Use SLAM_EPOCH_CLOCK=1 on the live Inkling adapter with synchronized clocks; receipt-only input may be replayed or buffered.".into());
    }
    if slam["tracking"] != "tracking"
        || !slam["age_s"].as_f64().is_some_and(|n| n.is_finite() && (0.0..2.0).contains(&n))
        || !["x", "y"].iter().all(|key| slam["usablePose"][key].as_f64().is_some_and(|n| n.is_finite() && n.abs() < 10000.0))
    {
        return Err("SLAM needs fresh tracking and a usable pose to verify the robot source.".into());
    }
    let epoch = slam["serviceEpoch"].as_str().filter(|s| !s.is_empty())
        .ok_or("Update SLAM to report its service epoch before verifying a robot source.")?;
    let source_id = slam["sourceId"].as_str().filter(|s| !s.is_empty())
        .ok_or("SLAM did not identify its map source.")?;
    Ok(json!({"status":"verified","method":"adapter_address","sourceId":source_id,"serviceEpoch":epoch,
        "reason":"Live SLAM adapter address matches the selected robot's fresh native connection. This verifies the reported source, not calibration or physical clearance."}))
}

pub(super) fn describe(robot: &Value, snapshot: &Value, slam: &Value) -> Value {
    verify(robot, snapshot, slam).unwrap_or_else(|reason| json!({"status":"not_verified","reason":reason}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_live_matching_native_sources_are_verified() {
        let robot = json!({"id":"r","bridgeId":"desktop-lan","ipAddress":"192.168.1.20"});
        let snapshot = json!({"robotId":"r","connection":{"ipAddress":"192.168.1.20","status":"connected","observationAgeSeconds":0.1}});
        let slam = json!({"sourceRobotAddress":"192.168.1.20","sourceId":"source","serviceEpoch":"epoch","tracking":"tracking","age_s":0.1,"age_basis":"acquisition","usablePose":{"x":0,"y":0}});
        assert_eq!(verify(&robot, &snapshot, &slam).unwrap()["method"], "adapter_address");
        for (key, value) in [
            ("sourceRobotAddress", json!("192.168.1.21")),
            ("sourceRobotAddress", Value::Null),
            ("age_basis", json!("receipt")),
            ("age_s", json!(2)),
            ("age_s", json!(-1)),
            ("tracking", json!("lost")),
            ("usablePose", Value::Null),
            ("serviceEpoch", Value::Null),
            ("sourceId", Value::Null),
        ] {
            let mut invalid = slam.clone();
            invalid[key] = value;
            assert_eq!(describe(&robot, &snapshot, &invalid)["status"], "not_verified", "{key}");
        }
        let mut stale = snapshot.clone();
        stale["connection"]["status"] = json!("disconnected");
        assert!(verify(&robot, &stale, &slam).is_err());
        stale = snapshot.clone();
        stale["connection"]["ipAddress"] = json!("192.168.1.21");
        assert!(verify(&robot, &stale, &slam).is_err());
        let mut remote = robot.clone();
        remote["bridgeId"] = json!("remote-bridge");
        assert!(verify(&remote, &snapshot, &slam).is_err());
    }
}

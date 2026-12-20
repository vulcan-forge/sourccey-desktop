use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::process::Command;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct ThermalData {
    pub temperature_celsius: Option<f64>,
    pub status: String,
    pub fan_speed_rpm: Option<u32>,
    pub fan_running: Option<bool>,
    pub cooling_state: Option<u32>,
    pub cooling_max_state: Option<u32>,
    pub source: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Default, Clone, PartialEq)]
pub struct BatteryData {
    pub voltage: f64,
    #[serde(default)]
    pub current_a: f64,
    #[serde(default)]
    pub remaining_capacity_ah: f64,
    #[serde(default)]
    pub max_capacity_ah: f64,
    pub state_of_charge: i32,
    #[serde(default)]
    pub max_error: i32,
    #[serde(default)]
    pub error: Option<String>,
}

const DISCOVERY_MAGIC: &str = "SOURCCEY_DISCOVER_V1";
const DISCOVERY_PORT: u16 = 42111;
const SOURCCEY_COMMAND_PORT: u16 = 5555;
const SOURCCEY_OBSERVATION_PORT: u16 = 5556;
const DISCOVERY_TIMEOUT_MS: u64 = 2_500;
const DISCOVERY_READ_TIMEOUT_MS: u64 = 50;
// Keep the full search window on quiet networks. After the third broadcast
// allow a final response window, extended for each newly found host.
const DISCOVERY_QUIET_MS: u64 = 200;
const DISCOVERY_SEND_INTERVAL_MS: u64 = 200;
const DISCOVERY_MAX_SEND_ATTEMPTS: usize = 3;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLanRobotHost {
    pub device_id: Option<String>,
    pub ip_address: String,
    pub host_running: bool,
    pub kiosk_version: Option<String>,
    pub command_port: u16,
    pub observation_port: u16,
    pub source: String,
    pub protocol_version: Option<u16>,
    pub robot_name: Option<String>,
    pub nickname: Option<String>,
    pub robot_type: Option<String>,
    pub hostname: Option<String>,
    pub capabilities: Option<Vec<String>>,
    pub battery_data: Option<BatteryData>,
    pub thermal_data: Option<ThermalData>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LanRobotDiscoveryResult {
    pub local_ip: String,
    pub subnet: String,
    pub hosts: Vec<DiscoveredLanRobotHost>,
    pub message: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SourcceyDiscoveredRobot {
    #[serde(alias = "deviceId")]
    device_id: Option<String>,
    id: Option<String>,
    discovery_magic: String,
    protocol: Option<String>,
    robot_type: String,
    host_running: Option<bool>,
    kiosk_version: Option<String>,
    command_port: Option<u16>,
    observation_port: Option<u16>,
    battery_data: Option<BatteryData>,
    thermal_data: Option<ThermalData>,
}

pub struct LanRobotDiscoveryService;

impl LanRobotDiscoveryService {
    pub async fn discover_lan_robots() -> Result<LanRobotDiscoveryResult, String> {
        let local_ip = resolve_private_ipv4().ok_or_else(|| {
            "Unable to detect a private LAN address on this desktop. Connect to the same network as the robot and try again.".to_string()
        })?;
        let subnet = subnet_label(local_ip);
        let hosts = tauri::async_runtime::spawn_blocking(move || broadcast_discover(local_ip))
            .await
            .map_err(|error| format!("Robot discovery task failed: {}", error))??;
        let message = if hosts.is_empty() {
            Some(
                "No robots replied to the Sourccey LAN discovery broadcast. Make sure the robot is powered on, on the same network, and running the discovery service."
                    .to_string(),
            )
        } else {
            None
        };

        Ok(LanRobotDiscoveryResult {
            local_ip: local_ip.to_string(),
            subnet,
            hosts,
            message,
        })
    }
}

fn broadcast_discover(local_ip: Ipv4Addr) -> Result<Vec<DiscoveredLanRobotHost>, String> {
    let socket = UdpSocket::bind(("0.0.0.0", 0))
        .map_err(|e| format!("Failed to bind discovery client socket: {}", e))?;
    socket
        .set_broadcast(true)
        .map_err(|e| format!("Failed to enable broadcast: {}", e))?;
    socket
        .set_read_timeout(Some(Duration::from_millis(DISCOVERY_READ_TIMEOUT_MS)))
        .map_err(|e| format!("Failed to set discovery timeout: {}", e))?;

    let broadcast_targets = get_broadcast_targets(local_ip);
    let mut send_attempts = 0usize;
    let mut last_send_at = Instant::now() - Duration::from_millis(DISCOVERY_SEND_INTERVAL_MS);
    let deadline = Instant::now() + Duration::from_millis(DISCOVERY_TIMEOUT_MS);
    let mut last_new_host = None;
    let mut found: HashMap<String, DiscoveredLanRobotHost> = HashMap::new();

    while Instant::now() < deadline {
        if send_attempts < DISCOVERY_MAX_SEND_ATTEMPTS
            && last_send_at.elapsed() >= Duration::from_millis(DISCOVERY_SEND_INTERVAL_MS)
        {
            for target in &broadcast_targets {
                let _ = socket.send_to(DISCOVERY_MAGIC.as_bytes(), (*target, DISCOVERY_PORT));
            }
            send_attempts += 1;
            last_send_at = Instant::now();
        }

        if send_attempts == DISCOVERY_MAX_SEND_ATTEMPTS
            && last_send_at.elapsed() >= Duration::from_millis(DISCOVERY_QUIET_MS)
            && last_new_host
                .is_some_and(|t: Instant| t.elapsed() >= Duration::from_millis(DISCOVERY_QUIET_MS))
        {
            break;
        }
        let mut buf = [0_u8; 8192];
        match socket.recv_from(&mut buf) {
            Ok((size, src)) => {
                let payload = String::from_utf8_lossy(&buf[..size]).trim().to_string();
                if let Some(entry) = parse_discovery_response(&payload, src.ip()) {
                    if found.insert(entry.ip_address.clone(), entry).is_none() {
                        last_new_host = Some(Instant::now());
                    }
                }
            }
            Err(error) => {
                if error.kind() != ErrorKind::WouldBlock && error.kind() != ErrorKind::TimedOut {
                    return Err(format!("Robot discovery receive error: {}", error));
                }
            }
        }
    }

    let mut hosts: Vec<_> = found.into_values().collect();
    hosts.sort_by_key(|host| {
        parse_ipv4(&host.ip_address)
            .map(|ip| ip.octets()[3])
            .unwrap_or(255)
    });
    Ok(hosts)
}

fn parse_discovery_response(payload: &str, source_ip: IpAddr) -> Option<DiscoveredLanRobotHost> {
    let parsed = serde_json::from_str::<SourcceyDiscoveredRobot>(payload).ok()?;
    if parsed.discovery_magic.trim() != DISCOVERY_MAGIC
        || parsed
            .protocol
            .as_deref()
            .is_some_and(|p| p != "sourccey-lan/v1")
        || parsed.command_port == Some(0)
        || parsed.observation_port == Some(0)
    {
        return None;
    }
    let robot_type = parsed.robot_type.trim();
    if !robot_type.eq_ignore_ascii_case("sourccey") {
        return None;
    }

    let ip_address = match source_ip {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => ip.to_string(),
    };

    Some(DiscoveredLanRobotHost {
        device_id: parsed.device_id.or(parsed.id).filter(|id| {
            !id.is_empty()
                && id.len() <= 128
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        }),
        ip_address,
        host_running: parsed.host_running.unwrap_or(true),
        kiosk_version: parsed.kiosk_version.filter(|v| {
            !v.is_empty()
                && v.len() <= 40
                && v.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-'))
        }),
        command_port: parsed.command_port.unwrap_or(SOURCCEY_COMMAND_PORT),
        observation_port: parsed.observation_port.unwrap_or(SOURCCEY_OBSERVATION_PORT),
        source: "udp-discovery".to_string(),
        protocol_version: None,
        robot_name: None,
        nickname: None,
        robot_type: Some("sourccey".to_string()),
        hostname: None,
        capabilities: None,
        battery_data: parsed.battery_data,
        thermal_data: parsed.thermal_data,
    })
}

fn get_broadcast_targets(local_ip: Ipv4Addr) -> Vec<IpAddr> {
    let mut targets = vec![IpAddr::V4(Ipv4Addr::BROADCAST)];
    let octets = local_ip.octets();
    let subnet_broadcast = IpAddr::V4(Ipv4Addr::new(octets[0], octets[1], octets[2], 255));
    if !targets.contains(&subnet_broadcast) {
        targets.push(subnet_broadcast);
    }
    // A controller may keep Ethernet as its default internet route while joined
    // to the robot hotspot. Probe that link directly instead of broadcasting only
    // on the default interface's subnet.
    let hotspot_ip: Ipv4Addr = "192.168.4.1".parse().expect("valid hotspot address");
    for target in [hotspot_ip, Ipv4Addr::new(192, 168, 4, 255)] {
        if !targets.contains(&IpAddr::V4(target)) {
            targets.push(IpAddr::V4(target));
        }
    }
    targets
}

fn resolve_private_ipv4() -> Option<Ipv4Addr> {
    try_udp_route_ipv4().filter(is_private_ipv4).or_else(|| {
        #[cfg(target_os = "windows")]
        {
            read_private_ipv4_from_ipconfig()
        }

        #[cfg(target_os = "linux")]
        {
            read_private_ipv4_from_hostname_i()
        }

        #[cfg(target_os = "macos")]
        {
            read_private_ipv4_from_ifconfig()
        }

        #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
        {
            None
        }
    })
}

fn try_udp_route_ipv4() -> Option<Ipv4Addr> {
    for destination in ["8.8.8.8:80", "1.1.1.1:80"] {
        let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
        if socket.connect(destination).is_ok() {
            if let Ok(local_addr) = socket.local_addr() {
                if let IpAddr::V4(ipv4) = local_addr.ip() {
                    if is_private_ipv4(&ipv4) {
                        return Some(ipv4);
                    }
                }
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn read_private_ipv4_from_ipconfig() -> Option<Ipv4Addr> {
    let output = Command::new("ipconfig").output().ok()?;
    let stdout = String::from_utf8(output.stdout).ok()?;
    extract_private_ipv4_from_text(&stdout)
}

#[cfg(target_os = "linux")]
fn read_private_ipv4_from_hostname_i() -> Option<Ipv4Addr> {
    let output = Command::new("hostname").arg("-I").output().ok()?;
    let stdout = String::from_utf8(output.stdout).ok()?;
    extract_private_ipv4_from_text(&stdout)
}

#[cfg(target_os = "macos")]
fn read_private_ipv4_from_ifconfig() -> Option<Ipv4Addr> {
    let output = Command::new("ifconfig").output().ok()?;
    let stdout = String::from_utf8(output.stdout).ok()?;
    extract_private_ipv4_from_text(&stdout)
}

fn extract_private_ipv4_from_text(value: &str) -> Option<Ipv4Addr> {
    value
        .split(|character: char| !(character.is_ascii_digit() || character == '.'))
        .filter_map(parse_ipv4)
        .find(is_private_ipv4)
}

fn parse_ipv4(value: &str) -> Option<Ipv4Addr> {
    value.trim().parse::<Ipv4Addr>().ok()
}

fn is_private_ipv4(ip: &Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    (a == 10) || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168)
}

fn subnet_label(ip: Ipv4Addr) -> String {
    let [a, b, c, _] = ip.octets();
    format!("{}.{}.{}.*", a, b, c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_private_ranges() {
        assert!(is_private_ipv4(&Ipv4Addr::new(192, 168, 1, 44)));
        assert!(is_private_ipv4(&Ipv4Addr::new(10, 0, 0, 7)));
        assert!(is_private_ipv4(&Ipv4Addr::new(172, 16, 5, 9)));
        assert!(!is_private_ipv4(&Ipv4Addr::new(8, 8, 8, 8)));
    }

    #[test]
    fn extracts_private_ipv4_from_mixed_text() {
        let sample = "IPv4 Address. . . . . . . . . . . : 192.168.1.25\nSecondary: 8.8.8.8";
        assert_eq!(
            extract_private_ipv4_from_text(sample),
            Some(Ipv4Addr::new(192, 168, 1, 25))
        );
    }

    #[test]
    fn formats_subnet_label() {
        assert_eq!(subnet_label(Ipv4Addr::new(192, 168, 5, 19)), "192.168.5.*");
    }

    #[test]
    fn discovery_probes_hotspot_when_default_route_uses_another_network() {
        let targets = get_broadcast_targets(Ipv4Addr::new(192, 168, 1, 20));
        assert!(targets.contains(&IpAddr::V4(Ipv4Addr::new(192, 168, 4, 1))));
        assert!(targets.contains(&IpAddr::V4(Ipv4Addr::new(192, 168, 4, 255))));
        assert!(targets.contains(&IpAddr::V4(Ipv4Addr::new(192, 168, 1, 255))));
    }

    #[test]
    fn parses_structured_discovery_response() {
        let payload = r#"{"discovery_magic":"SOURCCEY_DISCOVER_V1","robot_type":"sourccey"}"#;
        let parsed = parse_discovery_response(payload, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42)))
            .expect("expected discovery response");

        assert_eq!(parsed.ip_address, "192.168.1.42");
        assert_eq!(parsed.host_running, true);
        assert_eq!(parsed.command_port, 5555);
        assert_eq!(parsed.observation_port, 5556);
        assert_eq!(parsed.source, "udp-discovery");
        assert_eq!(parsed.protocol_version, None);
        assert_eq!(parsed.robot_name, None);
        assert_eq!(parsed.nickname, None);
        assert_eq!(parsed.robot_type.as_deref(), Some("sourccey"));
        assert_eq!(parsed.hostname, None);
        assert_eq!(parsed.capabilities, None);
        assert_eq!(parsed.battery_data, None);
        assert_eq!(parsed.thermal_data, None);
    }

    #[test]
    fn rejects_payload_without_discovery_magic() {
        let payload = r#"{"robot_name":"Sourccey","nickname":"sourccey","robot_type":"sourccey","port_zmq_cmd":5555,"port_zmq_observations":5556}"#;
        let parsed = parse_discovery_response(payload, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42)));

        assert!(parsed.is_none());
    }

    #[test]
    fn accepts_minimal_discovery_payload() {
        let payload = r#"{"discovery_magic":"SOURCCEY_DISCOVER_V1","robot_type":"sourccey"}"#;
        let parsed = parse_discovery_response(payload, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42)))
            .expect("expected discovery response");

        assert_eq!(parsed.ip_address, "192.168.1.42");
        assert!(parsed.host_running);
        assert_eq!(parsed.command_port, 5555);
        assert_eq!(parsed.observation_port, 5556);
        assert_eq!(parsed.robot_name, None);
        assert_eq!(parsed.nickname, None);
        assert_eq!(parsed.robot_type.as_deref(), Some("sourccey"));
        assert_eq!(parsed.battery_data, None);
        assert_eq!(parsed.thermal_data, None);
    }

    #[test]
    fn accepts_extended_discovery_payload_with_host_status() {
        let payload = r#"{"discovery_magic":"SOURCCEY_DISCOVER_V1","robot_type":"sourccey","host_running":false,"kiosk_version":"0.0.2-rc.1","id":"robot-01","command_port":5555,"observation_port":5556}"#;
        let parsed = parse_discovery_response(payload, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42)))
            .expect("expected discovery response");

        assert_eq!(parsed.ip_address, "192.168.1.42");
        assert_eq!(parsed.device_id.as_deref(), Some("robot-01"));
        assert!(!parsed.host_running);
        assert_eq!(parsed.kiosk_version.as_deref(), Some("0.0.2-rc.1"));
        assert_eq!(parsed.command_port, 5555);
        assert_eq!(parsed.observation_port, 5556);
    }

    #[test]
    fn accepts_battery_telemetry_in_discovery_payload() {
        let payload = r#"{"discovery_magic":"SOURCCEY_DISCOVER_V1","robot_type":"sourccey","battery_data":{"voltage":12.6,"current_a":-1.2,"remaining_capacity_ah":4.0,"max_capacity_ah":8.0,"state_of_charge":50,"max_error":2,"error":null}}"#;
        let parsed = parse_discovery_response(payload, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42)))
            .expect("expected discovery response");

        let battery = parsed.battery_data.expect("expected battery telemetry");
        assert_eq!(battery.state_of_charge, 50);
        assert_eq!(battery.voltage, 12.6);
    }

    #[test]
    fn accepts_thermal_telemetry_in_discovery_payload() {
        let payload = r#"{"discovery_magic":"SOURCCEY_DISCOVER_V1","robot_type":"sourccey","thermal_data":{"temperature_celsius":54.2,"status":"Normal","fan_speed_rpm":1800,"fan_running":true,"cooling_state":1,"cooling_max_state":4,"source":"/sys/class/thermal/thermal_zone0/temp"}}"#;
        let parsed = parse_discovery_response(payload, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42)))
            .expect("expected discovery response");

        let thermal = parsed.thermal_data.expect("expected thermal telemetry");
        assert_eq!(thermal.temperature_celsius, Some(54.2));
        assert_eq!(thermal.status, "Normal");
    }

    #[test]
    fn rejects_payload_without_robot_type() {
        let payload = r#"{"discovery_magic":"SOURCCEY_DISCOVER_V1"}"#;
        let parsed = parse_discovery_response(payload, IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42)));

        assert!(parsed.is_none());
    }
}

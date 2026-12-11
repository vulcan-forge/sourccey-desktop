//! Session-local visual records. No files, robot transport, or background capture.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

pub const TTL_SECONDS: u64 = 120;
const PER_WORKSPACE: usize = 8;
const TOTAL: usize = 32;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Marker {
    pub kind: String,
    pub label: String,
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
}
pub fn markers(value: &Value) -> Result<Vec<Marker>, String> {
    let items: Vec<Marker> =
        serde_json::from_value(value.clone()).map_err(|_| "Invalid marker fields")?;
    if items.is_empty() || items.len() > 24 {
        return Err("Use 1–24 markers".into());
    }
    for m in &items {
        if m.label.trim().is_empty()
            || m.label.len() > 80
            || m.label.chars().any(char::is_control)
            || ![m.x, m.y]
                .iter()
                .all(|n| n.is_finite() && (0.0..=1.0).contains(n))
        {
            return Err("Markers need a short label and finite normalized coordinates".into());
        }
        match m.kind.as_str() {
            "point" if m.width.is_none() && m.height.is_none() => {}
            "box"
                if m.width.zip(m.height).is_some_and(|(w, h)| {
                    w.is_finite()
                        && h.is_finite()
                        && w > 0.0
                        && h > 0.0
                        && m.x + w <= 1.0
                        && m.y + h <= 1.0
                }) => {}
            _ => {
                return Err(
                    "Use a point, or a box with positive width/height inside the image".into(),
                )
            }
        }
    }
    Ok(items)
}
struct Record {
    workspace: String,
    robot: String,
    born: Instant,
    data: Value,
}
#[derive(Default)]
pub struct VisualStore {
    records: VecDeque<Record>,
}
impl VisualStore {
    fn prune(&mut self) {
        self.records
            .retain(|r| r.born.elapsed() < Duration::from_secs(TTL_SECONDS));
    }
    pub fn insert(&mut self, workspace: &str, robot: &str, mut data: Value) -> Value {
        self.prune();
        while self
            .records
            .iter()
            .filter(|r| r.workspace == workspace)
            .count()
            >= PER_WORKSPACE
        {
            if let Some(i) = self.records.iter().position(|r| r.workspace == workspace) {
                self.records.remove(i);
            }
        }
        while self.records.len() >= TOTAL {
            self.records.pop_front();
        }
        data["visualId"] = json!(uuid::Uuid::new_v4().to_string());
        data["robotId"] = json!(robot);
        data["createdAt"] = json!(chrono::Utc::now().timestamp_millis());
        data["previewOnly"] = json!(true);
        data["expiresAfterSeconds"] = json!(TTL_SECONDS);
        data["ageSeconds"] = json!(0);
        self.records.push_back(Record {
            workspace: workspace.into(),
            robot: robot.into(),
            born: Instant::now(),
            data: data.clone(),
        });
        data
    }
    fn find(&mut self, workspace: &str, robot: &str, id: &str) -> Result<&mut Record, String> {
        self.prune();
        self.records
            .iter_mut()
            .find(|r| r.workspace == workspace && r.robot == robot && r.data["visualId"] == id)
            .ok_or("Visual is unavailable, expired, or outside this workspace/robot".into())
    }
    pub fn get(&mut self, workspace: &str, robot: &str, id: &str) -> Result<Value, String> {
        let record = self.find(workspace, robot, id)?;
        let mut data = record.data.clone();
        data["ageSeconds"] = json!(record.born.elapsed().as_secs_f64());
        Ok(data)
    }
    pub fn annotate(
        &mut self,
        workspace: &str,
        robot: &str,
        id: &str,
        markers: Vec<Marker>,
    ) -> Result<Value, String> {
        let record = self.find(workspace, robot, id)?;
        if record.data["kind"] != "camera" {
            return Err("Only a captured camera visual can receive image markers".into());
        }
        record.data["markers"] = json!(markers);
        record.data["annotationSource"] = json!("model_or_user_suggestion");
        self.get(workspace, robot, id)
    }
    pub fn list(&mut self, workspace: &str, robot: &str) -> Value {
        self.prune();
        json!({"visuals":self.records.iter().rev().filter(|r|r.workspace==workspace&&r.robot==robot).map(|r|{
            let mut v=r.data.clone();v.as_object_mut().unwrap().remove("jpegBase64");v["ageSeconds"]=json!(r.born.elapsed().as_secs_f64());v
        }).collect::<Vec<_>>()})
    }
    pub fn clear(&mut self, workspace: &str, robot: &str) -> Value {
        self.records
            .retain(|r| r.workspace != workspace || r.robot != robot);
        json!({"status":"cleared"})
    }
}
pub fn store() -> std::sync::MutexGuard<'static, VisualStore> {
    static STORE: OnceLock<Mutex<VisualStore>> = OnceLock::new();
    STORE
        .get_or_init(|| Mutex::new(VisualStore::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn geometry_cannot_escape_its_frame_or_accept_unknown_fields() {
        assert!(markers(&json!([{"kind":"point","label":"target","x":0.0,"y":1.0}])).is_ok());
        for m in [
            json!({"kind":"box","label":"bad","x":0.9,"y":0.5,"width":0.2,"height":0.1}),
            json!({"kind":"point","label":"bad","x":-1,"y":0}),
            json!({"kind":"point","label":"bad","x":0,"y":0,"url":"evil"}),
        ] {
            assert!(markers(&json!([m])).is_err());
        }
    }
    #[test]
    fn visuals_are_scoped_bounded_expire_and_keep_original_capture() {
        let mut s = VisualStore::default();
        let first = s.insert(
            "a",
            "robot",
            json!({"kind":"camera","observedAt":42,"jpegBase64":"original"}),
        );
        let id = first["visualId"].as_str().unwrap();
        assert!(s.get("b", "robot", id).is_err());
        assert!(s.get("a", "other", id).is_err());
        let marked = s
            .annotate(
                "a",
                "robot",
                id,
                markers(&json!([{"kind":"point","label":"target","x":0.2,"y":0.3}])).unwrap(),
            )
            .unwrap();
        assert_eq!(marked["observedAt"], 42);
        assert_eq!(marked["jpegBase64"], "original");
        s.records[0].born = Instant::now() - Duration::from_secs(121);
        assert!(s.get("a", "robot", id).is_err());
        for _ in 0..12 {
            s.insert("a", "robot", json!({"kind":"route"}));
        }
        assert_eq!(s.list("a", "robot")["visuals"].as_array().unwrap().len(), 8);
        s.clear("a", "robot");
        assert!(s.records.is_empty());
    }
}

"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { robotTool } from "../lib/robot-runtime";
import type { HarnessVisual, MapAssociation, Marker } from "./types";
import { HarnessVisualView } from "./visual";
import { useVisualSelection } from "./selection";
import { receiveVisual, visualTiming } from "./timing";
import "./styles.css";

export function HarnessPanel({ robotId, cameras }: { robotId: string; cameras: { name: string }[] }) {
  const [expanded, setExpanded] = useState(false);
  const [visuals, setVisuals] = useState<HarnessVisual[]>([]);
  const [selected, setSelected] = useVisualSelection();
  const [association, setAssociation] = useState<MapAssociation | null>(null);
  const [camera, setCamera] = useState("");
  const [label, setLabel] = useState("Target");
  const [goalX, setGoalX] = useState(""), [goalY, setGoalY] = useState("");
  const [radius, setRadius] = useState("0.3"), [standoff, setStandoff] = useState("0.2");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const refreshSequence = useRef(0);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++refreshSequence.current;
    const [result, context] = await Promise.all([
      robotTool<{ visuals: HarnessVisual[] }>(robotId, "get_harness_visuals", {}, signal),
      robotTool<{ slamAssociation: MapAssociation }>(robotId, "get_harness_context", {}, signal)
        .catch(() => ({ slamAssociation: { status: "not_verified" as const, reason: "Could not verify the live robot and SLAM source. Check both connections." } })),
    ]);
    if (!signal?.aborted && sequence === refreshSequence.current) {
      const receivedAt = performance.now();
      setVisuals(result.visuals);
      setAssociation(context.slamAssociation);
      setSelected(current => {
        if (!current || current.unavailable) return current;
        const metadata = result.visuals.find(v => v.visualId === current.visualId);
        return metadata ? receiveVisual({ ...current, ...metadata }, receivedAt) : { ...current, jpegBase64: undefined, unavailable: "removed" };
      });
    }
  }, [robotId, setSelected]);
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { if (!document.hidden) await refresh(controller.signal); } catch (e) { if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e));
        setAssociation({ status: "not_verified", reason: "Live verification is unavailable. Check the robot and SLAM connections." });
      } }
      if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 2000);
    };
    void poll(); return () => { controller.abort(); clearTimeout(timer); };
  }, [expanded, refresh]);
  const run = async (name: string, args: Record<string, unknown>, select = true) => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const data = await robotTool<HarnessVisual>(robotId, name, args);
      if (select) setSelected(receiveVisual(data));
      if (name === "clear_harness_visuals") setSelected(null);
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const addPoint = (x: number, y: number) => {
    if (!selected || visualTiming(selected, performance.now()).expired || busy || !label.trim()) return;
    const marker: Marker = { kind: "point", label: label.trim(), x, y };
    void run("annotate_harness_camera", { visual_id: selected.visualId, markers: [...(selected.markers || []), marker] });
  };
  return <details className="harness-panel" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>Robot Harness <small>Built-in LLM helpers</small></summary>
    {expanded && <div className="harness-panel-content">
      <p className="robot-note">Capture and annotate a camera frame, or preview a SLAM route. LLMs use these same tools. Previews do not move the robot and expire after two minutes.</p>
      {error && <p className="robot-error" role="alert">{error}</p>}
      <div className="harness-fields">
        <label>Camera<select aria-label="Harness camera" value={camera || cameras[0]?.name || ""} onChange={e => setCamera(e.target.value)}>{cameras.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}</select></label>
        <button className="robot-subtle" disabled={busy || !cameras.length} onClick={() => void run("capture_harness_camera", { camera: camera || cameras[0]?.name })}>Capture snapshot</button>
      </div>
      <div className="harness-association" role="status" aria-label="Robot map association">
        <strong>{association?.status === "verified" ? "Robot source verified" : "Robot source not verified"}</strong>
        <p>{association?.reason || "Checking the selected robot against the live SLAM source…"}</p>
      </div>
      <form className="harness-fields" onSubmit={e => { e.preventDefault(); void run("preview_harness_route", { goal_x: Number(goalX), goal_y: Number(goalY), radius: Number(radius), standoff: Number(standoff) }); }}>
        <label>Map target X (m)<input aria-label="Map target X" type="number" step="any" min="-10000" max="10000" required value={goalX} onChange={e => setGoalX(e.target.value)} /></label>
        <label>Map target Y (m)<input aria-label="Map target Y" type="number" step="any" min="-10000" max="10000" required value={goalY} onChange={e => setGoalY(e.target.value)} /></label>
        <label>Footprint radius (m)<input aria-label="Route footprint radius" type="number" step="any" min="0.05" max="2" required value={radius} onChange={e => setRadius(e.target.value)} /></label>
        <label>Standoff (m)<input aria-label="Route standoff" type="number" step="any" min="0" max="5" required value={standoff} onChange={e => setStandoff(e.target.value)} /></label>
        <button className="robot-subtle" disabled={busy || association?.status !== "verified"}>Preview SLAM route</button>
      </form>
      <p className="robot-note">Route dimensions are planning inputs; verify the footprint for your robot.</p>
      <div className="harness-fields"><label>Saved preview<select aria-label="Harness preview" value={selected?.visualId || ""} onChange={e => { if (e.target.value) void run("get_harness_visual", { visual_id: e.target.value }); else setSelected(null); }}><option value="">Choose a preview</option>{visuals.map(v => <option key={v.visualId} value={v.visualId}>{v.kind === "camera" ? v.camera : "SLAM route"} · {new Date(v.createdAt).toLocaleTimeString()}</option>)}</select></label><button className="robot-subtle" disabled={busy || !visuals.length} onClick={() => void run("clear_harness_visuals", {}, false)}>Clear previews</button></div>
      {selected && <>
        {selected.kind === "camera" && !selected.unavailable && <label>Marker label<input aria-label="Harness marker label" maxLength={80} value={label} onChange={e => setLabel(e.target.value)} /><small>Click the snapshot to add a point. LLM tools also support boxes.</small></label>}
        <HarnessVisualView visual={selected} onPoint={selected.kind === "camera" && !selected.unavailable ? addPoint : undefined} />
        <p className="robot-note">{selected.note}</p>
        <details><summary>Preview coordinates and evidence</summary><pre>{JSON.stringify({ ...selected, jpegBase64: undefined, receivedAtMonotonic: undefined, unavailable: undefined }, null, 2)}</pre></details>
      </>}
    </div>}
  </details>;
}

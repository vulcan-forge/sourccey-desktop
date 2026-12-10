"use client";
import { useEffect, useState } from "react";
import { robotTool } from "../lib/robot-runtime";
import type { HarnessVisual } from "./types";
import { HarnessVisualView } from "./visual";
import "./styles.css";

/** Tool traces contain metadata only. Fetch retained bytes on explicit preview. */
export function HarnessTrace({ text }: { text: string }) {
  const [visual, setVisual] = useState<HarnessVisual | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!visual) return;
    const timer = setTimeout(() => { setVisual(null); setError("Preview expired. Capture a new observation."); }, Math.max(0, visual.expiresAfterSeconds - (visual.ageSeconds || 0)) * 1000);
    return () => clearTimeout(timer);
  }, [visual]);
  let metadata: HarnessVisual;
  try {
    const value = JSON.parse(text.slice(text.indexOf("\n") + 1));
    if (!value || !["camera", "route"].includes(value.kind) || typeof value.visualId !== "string" || typeof value.robotId !== "string") return null;
    metadata = value;
  } catch { return null; }
  const show = async () => {
    setBusy(true); setError("");
    try { setVisual(await robotTool<HarnessVisual>(metadata.robotId, "get_harness_visual", { visual_id: metadata.visualId })); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <div className="harness-panel-content">
    <button className="robot-subtle" disabled={busy} onClick={() => void show()}>Show saved visual</button>
    {error && <p role="status">{error}</p>}
    {visual && <HarnessVisualView visual={visual} />}
  </div>;
}

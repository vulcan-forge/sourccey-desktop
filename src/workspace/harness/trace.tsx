"use client";
import { useState } from "react";
import { robotTool } from "../lib/robot-runtime";
import type { HarnessVisual } from "./types";
import { HarnessVisualView } from "./visual";
import { useVisualSelection } from "./selection";
import { receiveVisual } from "./timing";
import "./styles.css";

/** Tool traces contain metadata only. Fetch retained bytes on explicit preview. */
export function HarnessTrace({ text }: { text: string }) {
  const [visual, setVisual] = useVisualSelection();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  let metadata: HarnessVisual;
  try {
    const value = JSON.parse(text.slice(text.indexOf("\n") + 1));
    if (!value || !["camera", "route"].includes(value.kind) || typeof value.visualId !== "string" || typeof value.robotId !== "string") return null;
    metadata = value;
  } catch { return null; }
  const show = async () => {
    setBusy(true); setError("");
    try { setVisual(receiveVisual(await robotTool<HarnessVisual>(metadata.robotId, "get_harness_visual", { visual_id: metadata.visualId }))); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <div className="harness-panel-content">
    <button className="robot-subtle" disabled={busy} onClick={() => void show()}>Show saved visual</button>
    {error && <p role="status">{error}</p>}
    {visual && <HarnessVisualView visual={visual} />}
  </div>;
}

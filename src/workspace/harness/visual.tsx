"use client";
import Image from "next/image";
import { useEffect, useState } from "react";
import { routeGeometry } from "./geometry";
import { visualTiming } from "./timing";
import type { HarnessVisual } from "./types";

export function HarnessVisualView({ visual, onPoint }: { visual: HarnessVisual; onPoint?: (x: number, y: number) => void }) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (visual.unavailable) return;
    const tick = () => setNow(performance.now());
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [visual.unavailable]);
  const timing = visualTiming(visual, now);
  if (timing.expired) return <figure className="harness-visual"><p className="harness-expired" role="status">{visual.unavailable === "removed" ? "Preview unavailable or expired." : "Preview expired."} Capture a new snapshot or request a new route.</p></figure>;
  const freshness = <div className="harness-freshness" aria-label="Preview freshness">
    <span>{visual.kind === "camera" ? "Historical snapshot" : "Historical route"} · {Math.floor(timing.age)}s old</span>
    <span>Expires in {Math.ceil(timing.remaining)}s</span>
    <span>{timing.evidenceAge === null ? "Observation age unknown" : `${visual.kind === "camera" ? "Frame receipt" : "Map input"} age ${timing.evidenceAge.toFixed(1)}s (${visual.evidenceAgeBasis || "receipt"})`}</span>
    {visual.kind === "route" && timing.evidenceAge !== null && timing.evidenceAge >= 2 && <strong>Map evidence is stale. Request a new preview.</strong>}
  </div>;
  if (visual.kind === "camera") return <figure className="harness-visual">
    {freshness}
    <div className="harness-camera" role={onPoint ? "button" : undefined} tabIndex={onPoint ? 0 : undefined}
      aria-label={onPoint ? "Add marker to captured camera; Enter places it in the center" : "Annotated camera snapshot"}
      onKeyDown={event => { if (onPoint && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onPoint(.5, .5); } }}
      onClick={event => { if (!onPoint) return; const r = event.currentTarget.getBoundingClientRect(); onPoint(Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (event.clientY - r.top) / r.height))); }}>
      {visual.jpegBase64 && <Image unoptimized width={1000} height={750} src={`data:image/jpeg;base64,${visual.jpegBase64}`} alt={`${visual.camera} captured robot camera`} />}
      {visual.markers?.map((m, index) => <span key={index} className={`harness-marker harness-marker-${m.kind}`} style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, ...(m.kind === "box" ? { width: `${(m.width || 0) * 100}%`, height: `${(m.height || 0) * 100}%` } : {}) }}><span>{index + 1}. {m.label}</span></span>)}
    </div>
    <figcaption>Snapshot · {visual.camera} · image coordinates · suggested markers</figcaption>
  </figure>;
  const points = [...(visual.path || []), ...(visual.goal ? [visual.goal] : []), ...(visual.pose ? [[visual.pose.x, visual.pose.y] as [number, number]] : [])];
  if (!points.length) return <p>No route geometry available.</p>;
  const { project, scaleBar } = routeGeometry(points);
  const goal = visual.goal && project(visual.goal), pose = visual.pose && project([visual.pose.x, visual.pose.y]);
  return <figure className="harness-visual">
    {freshness}
    <svg className="harness-route" viewBox="0 0 400 310" role="img" aria-label="SLAM route preview in map coordinates; no movement executed">
      <path d="M30 20V250H370" fill="none" stroke="currentColor" opacity=".35" />
      <polyline points={(visual.path || []).map(p => project(p).join(",")).join(" ")} fill="none" stroke="#55d8b1" strokeWidth="3" />
      {pose && <><circle cx={pose[0]} cy={pose[1]} r="6" fill="#7ab7ff" /><text x={pose[0] + 8} y={pose[1] - 8}>Pose</text></>}
      {goal && <><circle cx={goal[0]} cy={goal[1]} r="8" fill="none" stroke="#ffcd68" strokeWidth="3" /><text x={Math.min(goal[0] + 10, 330)} y={goal[1] - 10}>Target</text></>}
      <path className="harness-scale-bar" d={`M30 282v-5m0 5h${scaleBar.pixels}m0-5v10m-${scaleBar.pixels} 0v-5`} fill="none" stroke="currentColor" strokeWidth="2" />
      <text x="30" y="302">{Number(scaleBar.metres.toPrecision(3))} m</text>
      <text x="40" y="20">Y ↑</text><text x="345" y="270">X →</text>
    </svg>
    <figcaption>Map route · revision {visual.revision} · metres · preview only</figcaption>
    <p className="robot-note">{visual.robotAssociation === "verified" ? "Robot source matched when planned. This verifies the adapter address, not calibration." : "Robot/map association is unverified."} This diagram does not show occupancy or establish clearance.</p>
  </figure>;
}

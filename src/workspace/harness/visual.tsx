"use client";
import Image from "next/image";
import type { HarnessVisual } from "./types";

export function HarnessVisualView({ visual, onPoint }: { visual: HarnessVisual; onPoint?: (x: number, y: number) => void }) {
  if (visual.kind === "camera") return <figure className="harness-visual">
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
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const minX = Math.min(...xs) - .25, maxX = Math.max(...xs) + .25, minY = Math.min(...ys) - .25, maxY = Math.max(...ys) + .25;
  const project = (p: [number, number]): [number, number] => [30 + (p[0] - minX) / (maxX - minX) * 340, 270 - (p[1] - minY) / (maxY - minY) * 240];
  const goal = visual.goal && project(visual.goal), pose = visual.pose && project([visual.pose.x, visual.pose.y]);
  return <figure className="harness-visual">
    <svg className="harness-route" viewBox="0 0 400 310" role="img" aria-label="SLAM route preview in map coordinates; no movement executed">
      <path d="M30 20V270H380" fill="none" stroke="currentColor" opacity=".35" />
      <polyline points={(visual.path || []).map(p => project(p).join(",")).join(" ")} fill="none" stroke="#55d8b1" strokeWidth="3" />
      {pose && <><circle cx={pose[0]} cy={pose[1]} r="6" fill="#7ab7ff" /><text x={pose[0] + 8} y={pose[1] - 8}>Pose</text></>}
      {goal && <><circle cx={goal[0]} cy={goal[1]} r="8" fill="none" stroke="#ffcd68" strokeWidth="3" /><text x={Math.min(goal[0] + 10, 330)} y={goal[1] - 10}>Target</text></>}
      <text x="30" y="298">X {minX.toFixed(2)} … {maxX.toFixed(2)} m</text>
      <text x="40" y="20">Y {minY.toFixed(2)} … {maxY.toFixed(2)} m ↑</text>
    </svg>
    <figcaption>Map route · revision {visual.revision} · metres · preview only</figcaption>
    <p className="robot-note">Robot/map association is unverified. This diagram does not show occupancy or establish clearance.</p>
  </figure>;
}

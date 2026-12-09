"use client";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink } from "lucide-react";
import type { DesktopPackage } from "../lib/packages";
export function PackageSlam({ pkg, desktop, onChange }: { pkg: DesktopPackage; desktop: boolean; onChange: () => Promise<void> }) {
  const [port, setPort] = useState(String(pkg.connection?.port || 7410));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const run = async (command: string, args?: Record<string, unknown>) => {
    setPending(true); setError("");
    try { await invoke(command, args); await onChange(); }
    catch (e) { setError(String(e)); }
    finally { setPending(false); }
  };
  return <section className="package-slam" aria-label="Sourccey SLAM connection">
    <p className="package-note">Connect the SLAM service running on this desktop. Your existing maps stay in its session folder.</p>
    {pkg.status === "connected" ? <>
      <div className="package-section-heading"><h4>Local service connected</h4><span>Port {pkg.connection?.port}</span></div>
      <p className="package-note">Tracking: {pkg.connection?.summary?.tracking || "Waiting for observations"}. Map status is also available to your chat.</p>
      <div className="package-actions"><button className="package-secondary" disabled={!desktop || pending} onClick={() => void run("open_slam_package")}><ExternalLink size={14} />Open map</button><button className="package-secondary" disabled={!desktop || pending} onClick={() => void run("disconnect_slam_package")}>Disconnect SLAM</button></div>
    </> : <form className="package-slam-form" onSubmit={e => { e.preventDefault(); void run("connect_slam_package", { port: Number(port) }); }}>
      <label>Local port<input aria-label="SLAM port" type="number" min="1024" max="65535" value={port} onChange={e => setPort(e.target.value)} disabled={!desktop || pending} required /></label>
      <button className="package-secondary" type="submit" disabled={!desktop || pending}>{pending ? "Connecting…" : "Connect SLAM"}</button>
    </form>}
    {pkg.status === "offline" && !error && <p className="package-note">The saved SLAM service is offline. Start it, then reconnect.</p>}
    {error && <p className="provider-error" role="alert">{error}</p>}
    <details className="package-start-help"><summary>Start Sourccey SLAM</summary><p className="package-note">From your Sourccey SLAM checkout, start the compiled service with its own local session:</p><pre>target/release/sourccey-slam --session sessions/default</pre><p className="package-note">SLAM uses its existing observation adapter and MCP tools. Connecting here reads status; it does not attach another robot observation consumer.</p></details>
  </section>;
}

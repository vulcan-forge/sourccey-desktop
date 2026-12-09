"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Box, Check, Download, X } from "lucide-react";
import catalog from "../../../packages/catalog.json";

type Package = (typeof catalog.packages)[number] & { status: "available" | "installed" | "planned"; error?: string };
type Progress = { running: boolean; status: string | null; percent: number; message?: string; error?: string; log?: string[] };
const subscribeToRuntime = () => () => {};
const serverRuntime = () => false;
export function Packages({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Match the static HTML first, then detect the native runtime after hydration.
  const desktop = useSyncExternalStore(subscribeToRuntime, isTauri, serverRuntime);
  const dialog = useRef<HTMLDialogElement>(null);
  const previousStatus = useRef<string | null>(null);
  const [packages, setPackages] = useState<Package[]>(catalog.packages.map(p => ({ ...p, status: p.driver ? "available" : "planned" })));
  const [progress, setProgress] = useState<Progress | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    if (!isTauri()) { setLoading(false); return; }
    try {
      const result = await invoke<{ packages: Package[] }>("list_packages");
      setPackages(result.packages);
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    if (open) { dialog.current?.showModal(); void load(); }
    else dialog.current?.close();
  }, [open, load]);
  useEffect(() => {
    if (!open || !isTauri()) return;
    let live = true;
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await invoke<Progress>("desktop_setup_progress");
        if (live) {
          setProgress(next);
          setBusy(next.running);
          if (!next.running && next.status === "success" && previousStatus.current !== "success") void load();
          previousStatus.current = next.status;
        }
      } catch (e) { if (live) setError(String(e)); }
      finally { inFlight = false; }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1500);
    return () => { live = false; clearInterval(timer); };
  }, [open, load]);
  const install = async (id: string) => {
    setBusy(true); setError("");
    try { await invoke("install_package", { id }); }
    catch (e) { setError(String(e)); setBusy(false); }
  };
  return <dialog aria-labelledby="packages-title" className="ai-dialog packages-dialog" ref={dialog} onCancel={onClose} onClick={e => { if (e.target === dialog.current) onClose(); }}>
    <div className="ai-dialog-heading"><div><Box size={20} /><h2 id="packages-title">Packages</h2></div><button className="icon-button" aria-label="Close packages" onClick={onClose}><X size={18} /></button></div>
    <div className="packages-content">
      <p>Extend your workspace. Install only the tools you need.</p>
      {!desktop && <p role="status">Open Sourccey Desktop to install packages.</p>}
      {error && <p className="provider-error" role="alert">{error}</p>}
      {packages.map(p => <article className="package-card" key={p.id}>
        <div><h3>{p.name}</h3><p>{p.description}</p><small>{p.platforms.join(" · ")}</small>{p.error && <p role="alert">{p.error}</p>}</div>
        {p.status === "planned" ? <span className="package-status">Coming soon</span> : p.status === "installed" ? <span className="package-status"><Check size={14} /> Installed</span> : <button className="discover-button" disabled={!desktop || busy || loading} onClick={() => void install(p.id)}><Download size={15} />{busy ? "Installing…" : "Install"}</button>}
      </article>)}
      {progress && (progress.running || progress.error || progress.status === "success") && <div className="package-progress" role="status" aria-live="polite">
        <p>{progress.error || progress.message || (progress.running ? "Preparing LeRobot…" : "Package installed")}</p>
        {progress.running && <progress value={progress.percent} max={100} aria-label="Package installation progress" />}
        {!!progress.log?.length && <details><summary>Installation details</summary><pre>{progress.log.join("\n")}</pre></details>}
      </div>}
    </div>
  </dialog>;
}

"use client";
import { invoke,isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Download,RefreshCw } from "lucide-react";
import { useEffect,useRef,useState,useSyncExternalStore } from "react";
import { BackButton } from "./back-button";
const subscribe = () => () => {};
const serverRuntime = () => false;
type Update = { status: "available" | "current" | "ready"; currentVersion?: string; version?: string; notes?: string };
export function Updates({ open, onClose }: { open: boolean; onClose: () => void }) {
  const desktop = useSyncExternalStore(subscribe, isTauri, serverRuntime);
  const dialog = useRef<HTMLDialogElement>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<{ received: number; total?: number } | null>(null);
  useEffect(() => { if (open) dialog.current?.showModal(); else dialog.current?.close(); }, [open]);
  useEffect(() => {
    if (!isTauri()) return;
    const subscription = listen<{ received: number; total?: number }>("desktop-update-progress", event => setProgress(event.payload));
    return () => { void subscription.then(stop => stop()); };
  }, []);
  const run = async (action: string) => {
    setBusy(action); setError("");
    if (action === "check") { setUpdate(null); setProgress(null); }
    if (action === "download") {
      setProgress(null);
      setUpdate(previous => previous ? { ...previous, status: "available" } : null);
    }
    try {
      const result = await invoke<Update>("desktop_updates", { action });
      setUpdate(previous => ({ ...previous, ...result }));
    } catch (e) { setError(String(e)); }
    finally { setBusy(""); }
  };
  return <dialog className="updates-dialog" ref={dialog} onCancel={onClose} onClose={onClose} aria-labelledby="updates-title">
    <header className="panel-heading"><BackButton onClick={onClose} label="Close updates" /><h2 id="updates-title">Update</h2></header>
    <div className="update-content">
      <div className="update-symbol"><Download size={28}/></div>
      <h3>{update?.status === "ready" ? "Ready to install" : update?.status === "available" ? "Update available" : update?.status === "current" ? "You’re up to date" : "Check for updates"}</h3>
      {(update?.version || update?.currentVersion) && <p>{update?.version ? `Version ${update.version}` : ""}{update?.currentVersion ? `${update.version ? " · " : ""}Installed ${update.currentVersion}` : ""}</p>}
      {update?.notes && <pre className="update-notes">{update.notes}</pre>}
      {busy === "download" && <div role="status"><progress max={progress?.total || undefined} value={progress?.total ? progress.received : undefined}/><p>{progress ? `${(progress.received / 1048576).toFixed(1)} MB downloaded` : "Starting download…"}</p></div>}
      {update?.status === "ready" && <p>Stop robot operations before restarting.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!desktop ? <p>Update in Sourccey Desktop.</p> : <div className="update-actions">
        <button className="secondary" disabled={!!busy} onClick={() => void run("check")}><RefreshCw size={16}/>{busy === "check" ? "Checking…" : "Check for updates"}</button>
        {update?.status === "available" && <button className="primary" disabled={!!busy} onClick={() => void run("download")}>{busy === "download" ? "Downloading…" : "Download update"}</button>}
        {update?.status === "ready" && <button className="primary" disabled={!!busy} onClick={() => void run("install")}>{busy === "install" ? "Installing…" : "Install and restart"}</button>}
      </div>}
    </div>
  </dialog>;
}

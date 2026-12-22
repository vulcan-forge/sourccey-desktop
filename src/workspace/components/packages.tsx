"use client";
import { invoke,isTauri } from "@tauri-apps/api/core";
import { Box,Check,ChevronDown,Download } from "lucide-react";
import { useCallback,useEffect,useRef,useState,useSyncExternalStore } from "react";
import catalog from "../../../packages/catalog.json";
import type { DesktopPackage,ModelDownload } from "../lib/packages";
import { BackButton } from "./back-button";
import { PackageModels } from "./package-models";
import { VoicePackage } from "./voice-input";
import { PackageSlam, type SlamFeed } from "./package-slam";
type Progress = { running: boolean; action?: string; status: string | null; startedAt?: number; percent: number; message?: string; error?: string; log?: string[] };
const subscribeToRuntime = () => () => {};
const serverRuntime = () => false;
export function Packages({ open, onClose, slam }: { open: boolean; onClose: () => void; slam:SlamFeed }) {
  const desktop = useSyncExternalStore(subscribeToRuntime, isTauri, serverRuntime);
  const dialog = useRef<HTMLDialogElement>(null);
  const previousStatus = useRef("");
  const [packages, setPackages] = useState<DesktopPackage[]>(catalog.packages.map(p => ({ ...p, status: p.driver || p.integration === "local-service" ? "available" : "planned" })));
  const [progress, setProgress] = useState<Progress | null>(null);
  const [download, setDownload] = useState<ModelDownload | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    if (!isTauri()) { setLoading(false); return; }
    try { const result = await invoke<{ packages: DesktopPackage[] }>("list_packages"); setPackages(result.packages); }
    catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }, []);
  const refresh = useCallback(async () => {
    await load();
    if (isTauri()) setDownload(await invoke<ModelDownload>("package_download_status"));
  }, [load]);
  useEffect(() => {
    if (!open) {dialog.current?.close(); return;}
    dialog.current?.showModal();
    const timer=window.setTimeout(()=>{if(slam.active||slam.error)setExpanded("slam");void load();},0);
    return ()=>window.clearTimeout(timer);
  }, [open, load, slam.active, slam.error]);
  useEffect(() => {
    if (!open || !isTauri()) return;
    let live = true; let inFlight = false;
    const poll = async () => {
      if (inFlight) return; inFlight = true;
      try {
        const [next, content] = await Promise.all([invoke<Progress>("desktop_setup_progress"), invoke<ModelDownload>("package_download_status")]);
        if (live) {
          setProgress(next); setBusy(next.running); setDownload(content);
          const signature = `${next.action}:${next.startedAt}:${next.running}:${next.status}:${content?.running}:${content?.status}`;
          if (signature !== previousStatus.current) { previousStatus.current = signature; await load(); }
        }
      } catch (e) { if (live) setError(String(e)); }
      finally { inFlight = false; }
    };
    void poll(); const timer = setInterval(() => void poll(), 1000);
    return () => { live = false; clearInterval(timer); };
  }, [open, load, slam.active, slam.error]);
  const install = async (id: string, action = "install") => {
    setBusy(true); setError("");
    try { await invoke("install_package", { id, action }); setRemove(null); }
    catch (e) { setError(String(e)); setBusy(false); }
  };
  return <dialog aria-labelledby="packages-title" className="ai-dialog packages-dialog" ref={dialog} onCancel={onClose}>
    <div className="ai-dialog-heading panel-heading"><BackButton label="Close packages" onClick={onClose} /><div><Box size={20} /><h2 id="packages-title">Packages</h2></div></div>
    <div className="packages-content">
      {!desktop && <p role="status">Install packages and models in Sourccey Desktop.</p>}
      {error && <p className="provider-error" role="alert">{error}</p>}
      {progress && (progress.running || progress.error) && <div className="package-progress" role="status" aria-live="polite">
        <p>{progress.error || progress.message || (progress.running ? "Preparing package…" : "Package operation complete")}</p>
        {progress.running && <progress value={progress.percent} max={100} aria-label="Package installation progress" />}
        {!!progress.log?.length && <details><summary>Installation details</summary><pre>{progress.log.join("\n")}</pre></details>}
      </div>}
      {packages.map(p => <article className="package-entry" key={p.id}>
        <div className="package-card"><div><h3>{p.name}</h3><p>{p.description}</p>{p.error && <p role="alert">{p.error}</p>}</div>
          {p.id==="whisper-base"?null:p.status === "planned" ? <span className="package-status">Coming soon</span> : p.status === "connected" ? <span className="package-status"><Check size={14} />Connected</span> : p.integration === "local-service" ? <span className="package-status">{p.status === "offline" ? "Offline" : p.managed?.installed?"Installed":p.managed?.supported?"Optional":"Local service"}</span> : p.status === "installed" ? <span className="package-status"><Check size={14} />Installed</span> : <button className="discover-button" disabled={!desktop || busy || loading} onClick={() => void install(p.id)}><Download size={15} />{busy ? "Installing…" : "Install"}</button>}
        </div>
        {p.id==="whisper-base"?(open && <VoicePackage onChange={load}/>):p.status !== "planned" && <>
          <button className="package-manage" aria-expanded={expanded === p.id} onClick={() => setExpanded(expanded === p.id ? null : p.id)}>Manage {p.name}<ChevronDown size={15} /></button>
          {expanded === p.id && <div className="package-detail">
            {p.integration === "local-service" ? <PackageSlam slam={slam} pkg={p} desktop={desktop} onChange={load} /> : <>
            <div className="package-section-heading"><h4>Runtime</h4><span>{p.status === "installed" ? "Installed on this desktop" : "Not installed"}</span></div>
            <p className="package-note">{p.runtime?.version || p.runtime?.revision?.slice(0,8) || "Robot tools and dependencies"}{p.runtime?.development ? " · Development checkout" : ""}</p>
            <div className="package-actions">
              <button className="package-secondary" disabled={!desktop || busy || loading} onClick={() => void install(p.id, p.status === "installed" ? "repair" : "install")}>{p.status === "installed" ? "Repair runtime" : "Install runtime"}</button>
              {p.canRemove && p.status === "installed" && <button className="package-secondary" disabled={!desktop || busy} onClick={() => setRemove(p.id)}>Remove runtime</button>}
            </div>
            {remove === p.id && <div className="package-remove-confirm"><p>Remove the runtime? Downloaded models will stay on this desktop.</p><button disabled={busy} onClick={() => void install(p.id, "remove")}>Confirm removal</button><button onClick={() => setRemove(null)}>Keep runtime</button></div>}
            <div className="package-ai-engine"><div><strong>AI engine</strong><p className="package-note">Optional inference dependencies, including XVLA. Model weights are separate.</p></div>{p.aiEngineInstalled ? <span className="package-status"><Check size={14} />Installed</span> : <button className="package-secondary" disabled={!desktop || busy || p.status !== "installed"} onClick={() => void install(p.id, "ai-engine")}>Install AI engine</button>}</div>
            <PackageModels pkg={p} desktop={desktop} download={download} onChange={refresh} />
            </>}
          </div>}
        </>}
      </article>)}

    </div>
  </dialog>;
}

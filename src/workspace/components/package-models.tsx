"use client";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Trash2, X, RotateCcw } from "lucide-react";
import { formatBytes, type DesktopPackage, type ModelDownload, type ModelPlan } from "../lib/packages";
export function PackageModels({ pkg, desktop, download, onChange }: {
  pkg: DesktopPackage; desktop: boolean; download: ModelDownload | null; onChange: () => Promise<void>;
}) {
  const [repo, setRepo] = useState("");
  const [revision, setRevision] = useState("");
  const [plan, setPlan] = useState<ModelPlan | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState<string | null>(null);
  const busy = pending || !!download?.running;
  const run = async (operation: () => Promise<unknown>) => {
    setPending(true); setError("");
    try { await operation(); await onChange(); }
    catch (e) { setError(String(e)); }
    finally { setPending(false); }
  };
  return <section className="package-models" aria-label={`${pkg.name} models`}>
    <div className="package-section-heading"><h4>AI models</h4><span>Optional downloads</span></div>
    <p className="package-note">Keep policies on this desktop. Downloading a model never starts the robot.</p>
    {(pkg.models || []).map(model => <article className="package-model" key={model.id}>
      <div><strong>{model.name}</strong><small>{model.policyType} · {formatBytes(model.totalBytes)} · Revision {model.revision.slice(0, 8)}</small>
        <span className={`package-model-state ${model.status === "damaged" ? "is-error" : ""}`}>{model.status === "damaged" ? "Files missing or damaged — remove and download again" : "Downloaded · Robot compatibility needs checking"}</span></div>
      {remove === model.id ? <div className="package-remove-confirm"><span>Remove this model from the desktop?</span><button disabled={busy} onClick={() => void run(async () => { await invoke("remove_package_model", { modelId: model.id }); setRemove(null); })}>Remove model</button><button onClick={() => setRemove(null)}>Keep model</button></div>
        : <button className="icon-button" aria-label={`Remove ${model.name}`} disabled={!desktop || busy} onClick={() => setRemove(model.id)}><Trash2 size={15} /></button>}
    </article>)}
    {!pkg.models?.length && <p className="package-note">No models downloaded yet.</p>}
    <form className="package-model-form" onSubmit={e => { e.preventDefault(); void run(async () => {
      const result = await invoke<ModelPlan>("preview_package_model", { packageId: pkg.id, repoId: repo.trim(), revision: revision.trim() || null }); setPlan(result);
    }); }}>
      <label>Hugging Face policy<input aria-label="Policy repository" placeholder="owner/model" value={repo} disabled={!desktop || busy} onChange={e => { setRepo(e.target.value); setPlan(null); }} required /></label>
      <label>Revision <span>optional</span><input aria-label="Model revision" placeholder="main, tag or commit" value={revision} disabled={!desktop || busy} onChange={e => { setRevision(e.target.value); setPlan(null); }} /></label>
      <button className="package-secondary" type="submit" disabled={!desktop || busy || !repo.trim()}>{pending ? "Working…" : "Review download"}</button>
    </form>
    <p className="package-note">Public LeRobot policies with safetensors weights. Private and gated repositories aren’t supported yet.</p>
    {plan && <div className="package-download-review" aria-label="Model download review">
      <h4>{plan.repoId}</h4><dl><div><dt>Download</dt><dd>{formatBytes(plan.totalBytes)} · {plan.files.length} files</dd></div>{plan.availableBytes != null && <div><dt>Free on desktop</dt><dd>{formatBytes(plan.availableBytes)}</dd></div>}<div><dt>Policy</dt><dd>{plan.policyType}</dd></div><div><dt>Revision</dt><dd title={plan.revision}>{plan.revision.slice(0, 12)}</dd></div><div><dt>License</dt><dd>{plan.license || "Check repository license"}</dd></div></dl>
      <details><summary>Required observations and actions</summary><pre>{JSON.stringify({ observations: plan.inputFeatures, actions: plan.outputFeatures }, null, 2)}</pre></details>
      <p className="package-note">Check these requirements against your robot before running. Additional policy dependencies may be needed.</p>
      <button className="discover-button" disabled={!desktop || busy} onClick={() => void run(async () => { await invoke("download_package_model", { planId: plan.id }); setPlan(null); })}><Download size={15} />Download model · {formatBytes(plan.totalBytes)}</button>
    </div>}
    {download?.status && <div className="package-download-status" role="status" aria-live="polite">
      <strong>{download.status === "completed" ? "Model downloaded" : download.running ? download.status === "cancelling" ? "Cancelling download…" : "Downloading model…" : download.status === "error" ? "Download failed" : download.status === "cancelled" ? "Download cancelled" : "Download interrupted"}</strong>
      <span>{download.repoId}</span>
      <p>{formatBytes(download.downloadedBytes)} / {formatBytes(download.totalBytes)}</p>
      {download.running && <progress aria-label="Model download progress" max={download.totalBytes || 1} value={download.downloadedBytes} />}
      {download.currentFile && <small className="package-current-file">{download.currentFile}</small>}
      {download.error && <p>{download.error}</p>}
      {download.running ? <button className="package-secondary" disabled={pending || download.status === "cancelling"} onClick={() => void run(() => invoke("cancel_package_download"))}><X size={14} />Cancel download</button>
        : ["error", "cancelled", "interrupted"].includes(download.status) && <button className="package-secondary" disabled={!desktop || pending} onClick={() => void run(() => invoke("retry_package_download"))}><RotateCcw size={14} />Retry download</button>}
    </div>}
    {error && <p className="provider-error" role="alert">{error}</p>}
  </section>;
}

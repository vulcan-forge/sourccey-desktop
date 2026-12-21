import { useEffect, useState } from "react";
import { workspaceFetch } from "@/workspace/lib/transport";

const servers = [
  [11434, "Ollama"], [1234, "LM Studio"], [8080, "llama.cpp"],
  [8000, "vLLM"], [30000, "SGLang"],
] as const;
export type LocalChoice = { port: number; model: string };
export const savedModel = "vulcan.desktop.localModel";

export function LocalAgent({ disabled, connect }: {
  disabled: boolean;
  connect: (choice: LocalChoice) => void;
}) {
  const [port, setPort] = useState<number>(11434);
  const [revision, refresh] = useState(0);
  const [models, setModels] = useState<string[]>([]);
  const [model, select] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let live = true;
    setBusy(true);
    setError("");
    setModels([]);
    select("");
    void workspaceFetch("/api/ai/localmodels", {
      method: "POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify({port}), signal: AbortSignal.timeout(10000),
    }).then(async response => {
      const data = await response.json();
      if (!response.ok || !data.models?.length) throw new Error(data.error || "No models available.");
      if (live) {
        setModels(data.models);
        select(data.models[0]);
      }
    }).catch(e => {
      if (live) setError(e.message || "Could not reach the server.");
    }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [port, revision]);
  return (
    <div className="local-agent">
      <label>Server on this computer
        <select value={port} disabled={disabled} onChange={e => {
          select(""); setBusy(true); setPort(Number(e.target.value));
        }}>
          {servers.map(([value, label]) =>
            <option key={value} value={value}>{label} · {value}</option>)}
        </select>
      </label>
      <small>Start a trusted server at 127.0.0.1:{port}. For Inkling 2 Mini, load a compatible GGUF in llama.cpp. Some servers forward requests to cloud models.</small>
      {busy ? <small role="status"><span className="spinner" aria-hidden /> Looking for models…</small> : error ?
        <small role="alert">{error}</small> :
        <label>Model
          <select value={model} disabled={disabled} onChange={e => select(e.target.value)}>
            {models.map(id => <option key={id}>{id}</option>)}
          </select>
        </label>}
      <div>
        <button disabled={disabled || busy} onClick={() => refresh(v => v + 1)}>Refresh</button>
        <button className="agent-connect" disabled={disabled || busy || !model}
          onClick={() => connect({port, model})}>{disabled ? "Connecting…" : "Connect model"}</button>
      </div>
    </div>
  );
}

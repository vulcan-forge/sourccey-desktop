import { Check, ExternalLink, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AIProviderId } from "@/workspace/lib/ai";

export type Phase = "ready" | "missing" | "login" | "installed" | "cancelled" | "failed" | "restart" | "api";
export type Action = "probe" | "install" | "login" | "connect";
export type Update = {
  stage: "download" | "verify" | "dependencies" | "browser" | "check";
  received: number;
  total: number | null;
};
export type Progress = {
  id: AIProviderId;
  action: Action | "cancel";
  update?: Update;
};

const labels = {
  install: "Starting installation…",
  login: "Starting sign-in…",
  probe: "Checking this computer…",
  connect: "Connecting…",
  cancel: "Cancelling…",
  download: "Downloading…",
  verify: "Verifying and installing…",
  dependencies: "Installing Grok Build SDK…",
  browser: "Finish sign-in in your browser",
  check: "Verifying sign-in…",
};

function Activity({ progress }: { progress: Progress }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  const { update, action } = progress;
  const stage = update?.stage ?? action;
  const bytes = update?.stage === "download" ? update : null;
  const percent = bytes?.total ? Math.min(100, Math.floor(bytes.received * 100 / bytes.total)) : undefined;
  const mb = (n: number) => (n / 1_000_000).toFixed(1) + " MB";
  return (
    <div className="setup-activity">
      <div className="setup-status">
        <LoaderCircle className="setup-spinner" size={16} aria-hidden />
        <span role="status">{labels[stage]}</span>
        <span aria-hidden>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
      </div>
      {bytes && <>
        <progress aria-label="Download progress" max={100} value={percent} />
        <div className="setup-bytes">
          <span>{mb(bytes.received)}{bytes.total ? " of " + mb(bytes.total) : ""}</span>
          {percent !== undefined && <span>{percent}%</span>}
        </div>
      </>}
      {stage === "browser" && <small>Studio will connect automatically when you finish.</small>}
    </div>
  );
}

export function SetupSteps({ id, name, label, phase, progress, error, run, disabled }: {
  id: AIProviderId; name: string; label: string; phase: Phase;
  progress?: Progress; error: string; run: (action: Action) => void; disabled: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.closest("section")?.scrollIntoView({ block: "nearest" });
  }, [phase, progress?.action, error]);
  const installed = phase !== "missing" && phase !== "failed";
  const ready = phase === "ready";
  const api = id === "claude";
  const action = ready ? "connect" : phase === "missing" ? "install" : phase === "failed" || api ? "probe" : "login";
  const button = {install: "Install", login: "Open", probe: "Check", connect: "Connect"}[action];
  return (
    <div ref={panel} className="agent-steps">
      <ol aria-label={name + " setup"}>
        <li aria-current={!installed ? "step" : undefined} data-done={installed}>
          <span>{installed ? <Check size={13} /> : "1"}</span>
          {installed ? "Installed" : "Install " + name}
        </li>
        <li aria-current={installed && !ready ? "step" : undefined} data-done={ready}>
          <span>{ready ? <Check size={13} /> : "2"}</span>
          {api ? (ready ? "API key configured" : "Configure API access") :
            ready ? "Signed in" : "Sign in with " + label}
        </li>
      </ol>
      {error && <small role="alert">{error}</small>}
      {progress ? <Activity key={progress.action} progress={progress} /> : <>
        {api && !ready && <small>Claude Code uses separate API billing. Set VULCAN_CLAUDE_API_KEY on this computer, then restart Studio.</small>}
        {phase === "login" && <small>Open your browser to sign in. Studio will connect when you finish.</small>}
        {phase === "missing" && !api && <small>Studio will download and verify the installer on this computer.</small>}
        <div className="setup-actions">
          {action !== "probe" && !ready && <button className="agent-link" disabled={disabled} onClick={() => run("probe")}>Check again</button>}
          <button disabled={disabled} className="agent-connect" aria-label={button + " " + name} onClick={() => run(action)}>
            {button}{action === "login" && <ExternalLink size={13} aria-hidden />}
          </button>
        </div>
      </>}
    </div>
  );
}

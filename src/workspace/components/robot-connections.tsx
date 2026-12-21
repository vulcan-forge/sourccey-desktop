"use client";
import { Copy,KeyRound,Link2,Plus,Unplug } from "@/workspace/components/icons";
import { desktopInfo,workspaceFetch } from "@/workspace/lib/transport";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect,useRef,useState,useSyncExternalStore } from "react";
import { ConnectionIntro } from "./connection-intro";
import { BackButton } from "./back-button";
type Bridge = { id: string; name: string; online: boolean; robotCount: number };
const subscribe = () => () => {};
export function RobotConnections({
  open,
  externalOnly = false,
  onClose,
}: {
  open: boolean;
  externalOnly?: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [bridges, setBridges] = useState<Bridge[]>([]);
  const [busy, setBusy] = useState(false);
  const [loadingSession, setLoadingSession] = useState(true);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [scope,setScope]=useState("robots:read");
  const [issuedScope,setIssuedScope]=useState("");
  const [copied, setCopied] = useState("");
  const [desktopOrigin, setDesktopOrigin] = useState("");
  useEffect(() => {
    if (isTauri()) void desktopInfo().then(info => setDesktopOrigin(info.origin)).catch(() => {});
  }, []);
  const browserOrigin = useSyncExternalStore(
    subscribe,
    () => location.origin,
    () => "",
  );
  const origin = desktopOrigin || browserOrigin;
  const call = async (action: string, body?: unknown) => {
    const r = await workspaceFetch(`/api/robots/${action}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-vulcan-request": "1", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "Connection failed.");
    return data;
  };
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    let inFlight = false;
    const controller = new AbortController();
    const load = () => {
      if (inFlight) return;
      inFlight = true;
      void workspaceFetch("/api/robots/session", {
        headers: { "x-vulcan-request": "1" },
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(10000),
        ]),
      })
        .then(async (r) => {
          const data = await r.json();
          if (!r.ok) throw new Error(data.error || "Connection failed.");
          if (live) {
            setBridges(data.bridges);
            setLoadingSession(false);
          }
        })
        .catch((e) => {
          if (live) setError(e.message);
        })
        .finally(() => {
          inFlight = false;
        });
    };
    load();
    const timer = setInterval(load, 3000);
    return () => {
      live = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [open]);
  const dismiss = () => {
    setLoadingSession(true);
    setCode("");
    setToken("");
    setCopied("");
    setError("");
    onClose();
  };
  const act = async (action: string, body: unknown = {}) => {
    setBusy(true);
    setError("");
    try {
      const data = await call(action, action === "tokens" ? {scope} : body);
      if (action === "pairing") setCode(data.code);
      if (action === "tokens") { setToken(data.token); setIssuedScope(scope); }
      if (action === "revoke") setToken("");
      if (action === "unpair")
        setBridges((old) =>
          old.filter((b) => b.id !== (body as { id: string }).id),
        );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Connection failed.");
    } finally {
      setBusy(false);
    }
  };
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
    } catch {
      setError("Copy was unavailable. Select and copy the value manually.");
    }
  };
  const command = `node scripts/vulcan-bridge.mjs pair --server ${origin} --code ${code} --name supercomputer`;
  return (
    <dialog
      ref={dialog}
      className={externalOnly ? "ai-dialog robot-connections-dialog external-manager" : "ai-dialog robot-connections-dialog"}
      aria-labelledby="robot-connections-title"
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else dismiss();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.stopPropagation();
      }}
    >
      <div className="ai-dialog-heading panel-heading"><BackButton
          label="Close robot connections"
          disabled={busy}
          onClick={dismiss}
         />
        <div>
          <Link2 size={19} />
          <h2 id="robot-connections-title">{externalOnly?"External agents":"Robot connections"}</h2>
        </div>

      </div>
      <div className="ai-dialog-content">
        {!externalOnly && <><ConnectionIntro icon={<Link2 size={20}/>} title="Robot connections" subtitle="Pair devices and manage MCP access"/>
        <h3>Local bridges</h3>
        <p className="provider-note">
          Pair a bridge to add robots. LAN discovery also works directly.
        </p>
        <div className="bridge-list">
          {bridges.length ? (
            bridges.map((b) => (
              <div className="connected-provider" key={b.id}>
                <span>
                  <span className={`status-dot ${b.online ? "online" : ""}`} />
                  <span>
                    {b.name}
                    <small>
                      {b.online ? `Online · ${b.robotCount} robots` : "Offline"}
                    </small>
                  </span>
                </span>
                <button
                  className="icon-button"
                  aria-label={`Unpair ${b.name}`}
                  disabled={busy || loadingSession}
                  onClick={() => void act("unpair", { id: b.id })}
                >
                  <Unplug size={15} />
                </button>
              </div>
            ))
          ) : (
            <p className="provider-note">No computers paired yet.</p>
          )}
        </div>
        <button
          className="local-check-button"
          disabled={busy || loadingSession}
          onClick={() => void act("pairing")}
        >
          <Plus size={15} />
          Pair a computer
        </button>
        {code && (
          <div className="bridge-pair-code">
            <p className="provider-note">
              Run in a Vulcan source checkout. Single-use code; expires in 10 minutes.
            </p>
            <code>{command}</code>
            <button
              className="provider-link"
              onClick={() => void copy(command, "pairing")}
            >
              <Copy size={13} />
              {copied === "pairing" ? "Copied" : "Copy command"}
            </button>
            <p className="provider-note">
              Then run <code>node scripts/vulcan-bridge.mjs run</code>. Robot
              endpoints are configured locally; this does not move hardware.
            </p>
          </div>
        )}
        </>}
        <div className="connected-providers">
          <h3>Agent access</h3>
          <p className="provider-note">
            Create a read-only token for Gemini CLI or Grok Build setup templates. Full tool access can control hardware.
          </p>
          <label className="agent-endpoint">
            MCP endpoint<code>{origin}/mcp</code>
          </label>
          <label className="agent-endpoint">
            Robot API<code>{origin}/api/v1</code>
          </label>
          <label className="agent-access-label">Tool access<select aria-label="Agent tool access" value={scope} onChange={e=>setScope(e.target.value)}><option value="workspace:control">Full tool access</option><option value="robots:read">Read-only</option></select></label>
          <button
            className="local-check-button"
            disabled={busy || loadingSession}
            onClick={() => void act("tokens")}
          >
            <KeyRound size={15} />
            Create agent token
          </button>
          {token && (
            <div className="provider-credentials">
              <label htmlFor="agent-token">
                Copy this token before closing
              </label>
              <div className="api-key-input">
                <input
                  id="agent-token"
                  aria-label="Agent access token"
                  type="password"
                  autoComplete="off"
                  value={token}
                  readOnly
                />
                <button
                  className="icon-button"
                  aria-label="Copy agent token"
                  onClick={() => void copy(token, "token")}
                >
                  <Copy size={14} />
                </button>
              </div>
              {copied === "token" && <small>Copied</small>}
              {issuedScope==="robots:read" && <details open={externalOnly}>
                <summary>Gemini CLI and Grok Build setup</summary>
                <p>Use the account signed in to your external client. Merge the template into its private MCP settings. Templates omit your token. Restarting Desktop changes the endpoint and ends access.</p>
                {(["Gemini CLI","Grok Build"] as const).map(client=>{
                  const gemini=client==="Gemini CLI";
                  const config=JSON.stringify({mcpServers:{vulcan:{
                    [gemini?"httpUrl":"url"]:origin+"/mcp",
                    headers:{Authorization:gemini?"Bearer REPLACE_WITH_READ_TOKEN":"Bearer ${env:VULCAN_MCP_TOKEN}"},
                    ...(gemini?{includeTools:["get_robot_status","discover_robots","list_bridges"]}:{})
                  }}},null,2);
                  return <div key={client}>
                    <p>{gemini?"In your private Gemini settings.json, replace REPLACE_WITH_READ_TOKEN with the read-only token.":"Set VULCAN_MCP_TOKEN in the Grok Build process environment and merge into mcp.json."}</p>
                    <button type="button" className="local-check-button" onClick={()=>void copy(config,client)}>{copied===client?"Copied":'Copy '+client+' template'}</button>
                  </div>
                })}
                <p>Keep tokens out of chats and shared repositories. Robot tool calls can count toward Vulcan usage.</p>
              </details>}
            </div>
          )}
          <button
            className="provider-link"
            disabled={busy || loadingSession}
            onClick={() => void act("revoke")}
          >
            Revoke agent tokens
          </button>
          <p className="provider-note">
            Pairings and tokens expire within 7 days or on restart.
            Tokens cannot create other tokens.
          </p>
        </div>
        {error && (
          <p className="provider-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </dialog>
  );
}

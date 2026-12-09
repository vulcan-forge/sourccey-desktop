"use client";
import { useEffect, useRef, useState } from "react";
import {
  BrainCircuit,
  Check,
  ChevronRight,
  Cpu,
  ExternalLink,
  KeyRound,
  RefreshCw,
  Star,
  Unplug,
  X,
} from "@/workspace/components/icons";
import { aiProviders, type AIProviderId, type AIConnection } from "@/workspace/lib/ai";
import type { useAIConnection } from "@/workspace/hooks/use-ai-connection";
type AI = ReturnType<typeof useAIConnection>;
export function AIConnections({
  ai,
  open,
  onClose,
  onConnected,
  onModels,
  initialProvider = "openrouter",
}: {
  ai: AI;
  open: boolean;
  onClose: () => void;
  onConnected: (connection: AIConnection) => void;
  onModels: (provider: AIProviderId) => void;
  initialProvider?: AIProviderId;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<AIProviderId>(initialProvider),
    [apiKey, setApiKey] = useState(""),
    [replaceKey, setReplaceKey] = useState(false),
    [notice, setNotice] = useState(""),
    [refreshing, setRefreshing] = useState<AIProviderId | null>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  const hosted = selected === "grok" || selected === "gemini" || selected === "openrouter",
    provider = aiProviders.find((p) => p.id === selected)!,
    connected = ai.connections.some((c) => c.provider === selected);
  const locked = ai.busy || ai.pending;
  const dismiss = () => {
    setApiKey("");
    setReplaceKey(false);
    setNotice("");
    ai.setError("");
    dialog.current?.close();
    onClose();
  };
  const connect = async () => {
    const connection = await ai.connectProvider(
      selected,
      hosted ? apiKey : undefined,
    );
    if (connection) {
      setApiKey("");
      setReplaceKey(false);
      dialog.current?.close();
      onConnected(connection);
      onClose();
    }
  };
  const refresh = async (id: AIProviderId) => {
    setRefreshing(id);
    setNotice("");
    if (await ai.refreshProvider(id))
      setNotice(
        `${aiProviders.find((p) => p.id === id)?.name} models updated.`,
      );
    setRefreshing(null);
  };
  return (
    <dialog
      ref={dialog}
      className="ai-dialog ai-manager-dialog"
      aria-labelledby="ai-title"
      onCancel={(e) => {
        if (ai.busy) e.preventDefault();
        else dismiss();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.stopPropagation();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !ai.busy) dismiss();
      }}
    >
      <div className="ai-dialog-heading">
        <div>
          <BrainCircuit size={19} />
          <h2 id="ai-title">AI connections</h2>
        </div>
        <button
          className="icon-button"
          aria-label="Close AI connections"
          disabled={ai.busy}
          onClick={dismiss}
        >
          <X size={19} />
        </button>
      </div>
      <div className="ai-dialog-content">
        {ai.connections.length > 0 && (
          <section
            className="provider-connections"
            aria-label="Connected providers"
          >
            <div className="provider-section-heading">
              <span>Connected providers</span>
              <span>{ai.connections.length}</span>
            </div>
            {ai.connections.map((c) => {
              const p = aiProviders.find((p) => p.id === c.provider)!;
              const isDefault = ai.connection?.provider === c.provider;
              const model = c.models.find(
                (m) => m.id === (isDefault ? ai.connection?.model : c.model),
              );
              return (
                <article
                  className={`provider-card ${c.status === "attention" ? "needs-attention" : ""}`}
                  key={c.provider}
                >
                  <div className="provider-card-header">
                    <span className="provider-monogram">
                      {c.provider === "local" ? (
                        <Cpu size={20} />
                      ) : (
                        p.name.slice(0, 1)
                      )}
                    </span>
                    <div>
                      <strong>{p.name}</strong>
                      <span>
                        <span
                          className={`status-dot ${c.status === "attention" ? "attention" : "online"}`}
                        />
                        {c.status === "attention"
                          ? "Check connection"
                          : "Connected"}{" "}
                        · {c.models.length}{" "}
                        {c.models.length === 1 ? "model" : "models"}
                      </span>
                    </div>
                    {isDefault && (
                      <span className="provider-default-label">
                        <Star size={11} fill="currentColor" />
                        Default
                      </span>
                    )}
                  </div>
                  <p className="provider-card-model">
                    {model?.name || c.model}
                  </p>
                  {c.error && <p className="provider-card-error">{c.error}</p>}
                  <div className="provider-card-actions">
                    <button
                      disabled={locked}
                      aria-label={`Browse ${p.name} models`}
                      onClick={() => {
                        dismiss();
                        onModels(c.provider);
                      }}
                    >
                      Models
                      <ChevronRight size={12} />
                    </button>
                    <button
                      disabled={locked}
                      aria-label={`Refresh ${p.name} models`}
                      onClick={() => void refresh(c.provider)}
                    >
                      <RefreshCw
                        size={13}
                        className={
                          refreshing === c.provider ? "refresh-spin" : ""
                        }
                      />
                      Refresh
                    </button>
                    {["openrouter", "grok", "gemini"].includes(c.provider) && (
                      <button
                        disabled={locked}
                        aria-label={`Replace ${p.name} key`}
                        onClick={() => {
                          setSelected(c.provider);
                          setReplaceKey(true);
                          setApiKey("");
                          setNotice("");
                          ai.setError("");
                        }}
                      >
                        Key
                      </button>
                    )}
                    <button
                      className="disconnect-provider"
                      aria-label={`Disconnect ${p.name}`}
                      title={`Disconnect ${p.name}`}
                      disabled={locked}
                      onClick={() => {
                        setApiKey("");
                        setReplaceKey(false);
                        void ai.disconnect(c.provider);
                      }}
                    >
                      <Unplug size={13} />
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        )}
        <div className="provider-section-heading">
          <span>{connected ? "Provider settings" : "Add a provider"}</span>
        </div>
        <select
          id="ai-provider"
          className="provider-select"
          aria-label="AI provider"
          value={selected}
          disabled={locked}
          onChange={(e) => {
            setSelected(e.target.value as AIProviderId);
            setApiKey("");
            setReplaceKey(false);
            setNotice("");
            ai.setError("");
          }}
        >
          {[...aiProviders]
            .sort((a, b) => Number(b.available) - Number(a.available))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {ai.connections.some((c) => c.provider === p.id)
                  ? " · Connected"
                  : !p.available
                    ? " · Not configured"
                    : ""}
              </option>
            ))}
        </select>
        {!provider.available ? (
          <div className="provider-unavailable">
            <span>Not configured</span>
            <p className="provider-note">
              ChatGPT plan access requires an approved Sign in with ChatGPT
              integration for this app. This connection is not available yet.
            </p>
          </div>
        ) : connected && !replaceKey ? (
          <div className="provider-already-connected">
            <Check size={15} />
            <span>{provider.name} is connected.</span>
            {hosted && (
              <button
                className="provider-link"
                disabled={locked}
                onClick={() => setReplaceKey(true)}
              >
                Replace key
              </button>
            )}
          </div>
        ) : (
          <form
            className="provider-connect-form"
            onSubmit={(e) => {
              e.preventDefault();
              void connect();
            }}
          >
            {hosted ? (
              <>
                <div className="provider-credentials">
                  <label htmlFor="provider-api-key">
                    {provider.name} API key
                  </label>
                  <div className="api-key-input">
                    <KeyRound size={15} />
                    <input
                      id="provider-api-key"
                      aria-label={`${provider.name} API key`}
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={apiKey}
                      disabled={locked}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        ai.setError("");
                      }}
                    />
                  </div>
                  <a
                    className="provider-link"
                    href={
                      selected === "openrouter"
                        ? "https://openrouter.ai/settings/keys"
                        : selected === "grok"
                        ? "https://console.x.ai/"
                        : "https://aistudio.google.com/api-keys"
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    Get an API key
                    <ExternalLink size={12} />
                  </a>
                </div>
                <p className="provider-note">
                  Your API account and billing. Keys stay in memory for
                  this session. Connecting does not generate text.
                </p>
              </>
            ) : selected === "claude" ? (
              <div className="provider-note">
                <p>Use the official Claude Code client installed on this desktop with your own Claude account. Sign in through that client first:</p>
                <code>claude auth login</code>
                <p>Sourccey checks the existing sign-in. Your plan limits apply. Disconnecting here leaves your Claude Code account signed in.</p>
                <a className="provider-link" href="https://code.claude.com/docs/en/setup" target="_blank" rel="noreferrer">Install Claude Code <ExternalLink size={12} /></a>
              </div>
            ) : (
              <p className="provider-note">
                Use tool-capable models installed in Ollama on this
                desktop. No downloads or cloud fallback.
              </p>
            )}
            <button
              className="discover-button provider-connect"
              disabled={locked || (hosted && !apiKey.trim())}
            >
              {ai.busy ? (
                <>
                  <span className="spinner" />
                  Connecting…
                </>
              ) : (
                <>
                  Connect {provider.name}
                  <ChevronRight size={15} />
                </>
              )}
            </button>
          </form>
        )}
        {ai.pending && (
          <p className="provider-note">
            Stop the current response to change connections.
          </p>
        )}
        {notice && (
          <p className="provider-success" role="status">
            <Check size={13} />
            {notice}
          </p>
        )}
        {ai.error && (
          <p className="provider-error" role="alert">
            {ai.error}
          </p>
        )}
      </div>
    </dialog>
  );
}

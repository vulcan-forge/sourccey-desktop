"use client";
import { ModelControls, modelChoice, modelName } from "./model-controls";
import { AgentLogo } from "./agent-logo";
import {
BrainCircuit,
Check,
ChevronRight,
Plus,
Search,
Star,
} from "@/workspace/components/icons";
import type { useAIConnection } from "@/workspace/hooks/use-ai-connection";
import { aiProviders,type AIProviderId,type AISelection } from "@/workspace/lib/ai";
import { useEffect,useRef,useState } from "react";
import { BackButton } from "./back-button";
type AI = ReturnType<typeof useAIConnection>;
export function ModelPicker({
  ai,
  selection,
  initialProvider,
  onSelect,
  onClose,
  onManage,
}: {
  ai: AI;
  selection: AISelection | null;
  initialProvider: AIProviderId | null;
  onSelect: (model: AISelection) => void;
  onClose: () => void;
  onManage: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    search = useRef<HTMLInputElement>(null);
  const codex = ai.connections.find(c => c.provider === "codex");
  const [draft, setDraft] = useState<AISelection | null>(selection);
  const draftModel = draft?.provider === "codex" ? codex?.models.find(m => m.id === draft.model) : undefined;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AIProviderId | null>(initialProvider);
  useEffect(() => {
    dialog.current?.showModal();
    search.current?.focus();
  }, []);
  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const groups = ai.connections
    .filter((c) => !filter || filter === c.provider)
    .map((c) => ({
      ...c,
      name: aiProviders.find((p) => p.id === c.provider)!.name,
      models: c.models.filter((m) =>
        `${modelName(m.name)} ${m.id} ${c.provider}`
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
      ),
    }))
    .filter((c) => c.models.length);
  return (
    <dialog
      ref={dialog}
      id="chat-model-picker"
      className="ai-dialog model-dialog"
      aria-labelledby="model-picker-title"
      onCancel={close}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLSelectElement) return;
        if (e.key === "Escape") e.stopPropagation();
        if (
          ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) &&
          !(
            e.target instanceof HTMLInputElement &&
            ["Home", "End"].includes(e.key)
          )
        ) {
          const options = Array.from(
            dialog.current?.querySelectorAll<HTMLButtonElement>(
              "[data-model-option]",
            ) || [],
          );
          if (!options.length) return;
          e.preventDefault();
          const i = options.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          options[
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? options.length - 1
                : e.key === "ArrowDown"
                  ? (i + 1) % options.length
                  : (i <= 0 ? options.length : i) - 1
          ]?.focus();
        }
      }}
    >
      <div className="ai-dialog-heading panel-heading"><BackButton
          label="Close model picker"
          onClick={close}
         />
        <div>
          <BrainCircuit size={19} />
          <h2 id="model-picker-title">Models</h2>
        </div>

      </div>
      <div className="model-search">
        <Search size={17} />
        <input
          ref={search}
          type="search"
          aria-label="Search models"
          placeholder="Search models…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <kbd>Esc</kbd>
      </div>
      <div
        className="model-provider-filters"
        aria-label="Filter models by provider"
      >
        <button aria-pressed={!filter} onClick={() => setFilter(null)}>
          All models
        </button>
        {ai.connections.map((c) => (
          <button
            key={c.provider}
            aria-pressed={filter === c.provider}
            onClick={() => setFilter(c.provider)}
          >
            <AgentLogo provider={c.provider} size={18} />
            {aiProviders.find((p) => p.id === c.provider)?.name}
            <span>{c.models.length}</span>
          </button>
        ))}
      </div>
      <div className="model-results">
        {groups.map((c) => (
          <section key={c.provider} aria-label={`${c.name} models`}>
            <div className="model-group-heading">
              <span>
                <span
                  className={`status-dot ${c.status === "attention" ? "attention" : "online"}`}
                />
                {c.name}
              </span>
              <span>
                {c.models.length} {c.models.length === 1 ? "model" : "models"}
              </span>
            </div>
            {c.models.map((m) => {
              const active =
                draft?.provider === c.provider && draft.model === m.id;
              const isDefault =
                ai.connection?.provider === c.provider &&
                ai.connection.model === m.id &&
                (!active || ((draft?.effort ?? undefined) === (ai.connection.effort ?? undefined)
                 && !!draft?.fast === !!ai.connection.fast));
              return (
                <div
                  className={`model-option-row ${active ? "is-selected" : ""}`}
                  key={m.id}
                >
                  <button
                    data-model-option
                    aria-label={`Use ${c.name} ${m.id}`}
                    aria-pressed={active}
                    disabled={ai.pending || ai.busy}
                    onClick={() => {
                      if (c.provider === "codex" && (m.efforts?.length || m.supportsFast)) {
                        setDraft(modelChoice(m, active ? draft : selection));
                        return;
                      }
                      onSelect({ provider: c.provider, model: m.id });
                      close();
                    }}
                  >
                    <span className="model-option-check">
                      {active ? (
                        <Check size={16} />
                      ) : (
                        <AgentLogo provider={c.provider} size={16} />
                      )}
                    </span>
                    <span className="model-option-name">
                      <strong>{modelName(m.name)}</strong>
                      {m.recommended ? <small>Provider default</small> : m.id !== "default" && m.name !== m.id && <small>{m.id}</small>}
                    </span>
                    {isDefault && (
                      <span className="model-default-badge">Default</span>
                    )}
                  </button>
                  <button
                    className={`model-row-default ${isDefault ? "is-default" : ""}`}
                    aria-label={`${isDefault ? "Default model" : "Make default"}: ${c.name} ${m.id}`}
                    title={
                      isDefault
                        ? "Default for new chats"
                        : "Make default for new chats"
                    }
                    disabled={isDefault || ai.pending || ai.busy}
                    onClick={() =>
                      void ai.setDefault(c.provider === "codex" ? modelChoice(m, draft) : { provider: c.provider, model: m.id })
                    }
                  >
                    <Star
                      size={15}
                      fill={isDefault ? "currentColor" : "none"}
                    />
                  </button>
                </div>
              );
            })}
          </section>
        ))}
        {!groups.length && (
          <div className="model-search-empty">
            <Search size={22} />
            <strong>No matching models</strong>
            <p>Try another search or connect a provider.</p>
            <button
              className="provider-link"
              onClick={() => {
                setQuery("");
                setFilter(null);
              }}
            >
              Clear filters
            </button>
          </div>
        )}
      </div>
      {draft && draftModel && (!filter || filter === "codex") && (draftModel.efforts?.length || draftModel.supportsFast) ? (
        <ModelControls model={draftModel} value={modelChoice(draftModel, draft)}
          disabled={ai.pending || ai.busy} change={setDraft}
          apply={() => { onSelect(modelChoice(draftModel, draft)); close(); }} />
      ) : null}
      <footer className="model-picker-footer">
        <button
          onClick={() => {
            close();
            onManage();
          }}
        >
          <Plus size={14} />
          Manage providers
          <ChevronRight size={13} />
        </button>
      </footer>
    </dialog>
  );
}

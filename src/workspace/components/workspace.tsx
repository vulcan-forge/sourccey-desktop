"use client";
import Image from "next/image";
import { Packages } from "@/workspace/components/packages";
import { Box, Download } from "lucide-react";
import { Updates } from "./updates";
import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowRight,
  ArrowUp,
  Bot,
  BrainCircuit,
  ChevronDown,
  ChevronRight,
  Cpu,
  Menu,
  Link2,
  MessageSquare,
  Plus,
  Radio,
  Search,
  Settings2,
  SquarePen,
  Star,
  Square,
  Sparkles,
  Wifi,
  X,
} from "@/workspace/components/icons";
import { useRobotWorkspace } from "@/workspace/hooks/use-robot-workspace";
import { useAIConnection } from "@/workspace/hooks/use-ai-connection";
import { RobotConnections } from "@/workspace/components/robot-connections";
import { ModelPicker } from "@/workspace/components/model-picker";
import { AIConnections } from "@/workspace/components/ai-connections";
import { RobotDetails } from "@/workspace/components/robot-details";
import { aiProviders, type AIProviderId, type AISelection } from "@/workspace/lib/ai";

export function Workspace() {
  const ai = useAIConnection();
  const w = useRobotWorkspace(ai.connection || undefined);
  const selection =
    w.chat?.ai ||
    (ai.connection
      ? { provider: ai.connection.provider, model: ai.connection.model }
      : null);
  const available =
    !!selection &&
    ai.connections.some(
      (c) =>
        c.provider === selection.provider &&
        c.models.some((m) => m.id === selection.model),
    );
  const isDefault =
    !!selection &&
    selection.provider === ai.connection?.provider &&
    selection.model === ai.connection?.model;
  const chooseModel = (choice: AISelection) => {
    const id = w.chatId || w.newChat();
    w.setChatModel(id, choice);
    w.setLeftOpen(false);
    w.setError("");
  };
  const noRobots = w.transport === "online" && w.robots.length === 0;
  const [packagesOpen, setPackagesOpen] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [robotConnectionsOpen, setRobotConnectionsOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState<AIProviderId | null>(null);
  const selectedProvider = ai.connections.find(
    (c) => c.provider === selection?.provider,
  );
  const selectedModel = selectedProvider?.models.find(
    (m) => m.id === selection?.model,
  );
  const providerName = aiProviders.find(
    (p) => p.id === selection?.provider,
  )?.name;
  const toolsEnabled = w.chat?.toolsEnabled ?? true;
  const browseModels = (provider: AIProviderId | null = null) => {
    setModelFilter(provider);
    setModelPickerOpen(true);
  };
  const [aiProvider, setAiProvider] = useState<AIProviderId>("openrouter");
  const [toolsOpen, setToolsOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const messageCount = w.chat?.messages.length;
  const { setLeftOpen, setRightOpen } = w;
  useEffect(() => {
    const container = bottom.current?.closest(".messages");
    container?.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  }, [messageCount]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLeftOpen(false);
        setRightOpen(false);
        setToolsOpen(false);
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [setLeftOpen, setRightOpen]);
  const openAI = (
    provider: AIProviderId = ai.connection?.provider || "openrouter",
  ) => {
    setAiProvider(provider);
    setAiOpen(true);
  };
  const openControls = () => {
    w.setControls(!w.active?.readOnly);
    w.setRightOpen(true);
    setToolsOpen(false);
  };
  const sendMessage = async () => {
    const text = w.draft.trim();
    if (!text || !available || !selection || ai.pending) return;
    const id = w.chatId || w.newChat();
    w.setChatModel(id, selection);
    const history = (w.chat?.messages || [])
      .filter((m) => m.role !== "tool")
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.text }));
    w.appendMessages(id, [{ role: "user", text }]);
    w.setDraft("");
    w.setDiscover(false);
    w.setError("");
    w.setNotice("");
    try {
      const reply = await ai.send(
        [...history, { role: "user", content: text }],
        selection,
        toolsEnabled,
      );
      w.applyToolResults(reply.tools);
      w.appendMessages(id, [
        ...reply.tools.map((tool) => ({
          role: "tool" as const,
          text: `${tool.name}\n${JSON.stringify(tool.result && typeof tool.result === "object" && "jpegBase64" in tool.result ? { ...tool.result, jpegBase64: "[JPEG frame]" } : tool.result, null, 2)}`,
          image: tool.result && typeof tool.result === "object" && "jpegBase64" in tool.result && typeof tool.result.jpegBase64 === "string" ? `data:image/jpeg;base64,${tool.result.jpegBase64}` : undefined,
        })),
        { role: "assistant", text: reply.message, model: selection.model },
      ]);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        w.setNotice("Response stopped.");
        return;
      }
      w.setError(
        error instanceof Error
          ? error.message
          : "The AI provider could not reply.",
      );
    }
  };
  return (
    <div className="workspace chat-mode">
      <header className="app-header">
        <div className="app-header-brand">
          <button
            className="icon-button navigation-toggle"
            aria-label={w.leftOpen ? "Close navigation" : "Open navigation"}
            aria-expanded={w.leftOpen}
            aria-controls="workspace-navigation"
            onClick={() => w.setLeftOpen(value => !value)}
          >
            <Menu size={20} />
          </button>
          <button
            className="brand"
            aria-label="Vulcan home"
            onClick={() => w.setDiscover(true)}
          >
            <Image
              src="/brand/vulcan-robotics.png"
              width={40}
              height={46}
              alt=""
              priority
            />
            <span>Vulcan Robotics</span>
          </button>
        </div>
        <div className="app-header-status">
          {ai.connection && (
            <button
              className="model-trigger"
              aria-label="AI connection settings"
              onClick={() => openAI()}
            >
              <BrainCircuit size={15} />
              <span>AI · {ai.connections.length}</span>
              <ChevronDown size={13} />
            </button>
          )}
          <button className="icon-button" aria-label="Open robotics" aria-expanded={w.rightOpen} aria-controls="robot-panel" onClick={() => w.setRightOpen(value => !value)}><Bot size={20} /></button>
          {w.selected && (
            <>
              <span className="header-robot-name">
                {w.active?.name}
                <span className={`status-dot ${w.ready ? "online" : ""}`} />
              </span>
              <button
                className="icon-button"
                aria-label="Show robot details"
                onClick={() => w.setRightOpen((v) => !v)}
              >
                <Settings2 size={18} />
              </button>
            </>
          )}
        </div>
      </header>
      <Updates open={updatesOpen} onClose={() => setUpdatesOpen(false)} />
      <Packages open={packagesOpen} onClose={() => setPackagesOpen(false)} />
      <RobotConnections
        open={robotConnectionsOpen}
        onClose={() => setRobotConnectionsOpen(false)}
      />
      {modelPickerOpen && (
        <ModelPicker
          ai={ai}
          selection={selection}
          initialProvider={modelFilter}
          onSelect={chooseModel}
          onClose={() => setModelPickerOpen(false)}
          onManage={() => openAI()}
        />
      )}
      <AIConnections
        key={aiProvider}
        ai={ai}
        open={aiOpen}
        initialProvider={aiProvider}
        onClose={() => setAiOpen(false)}
        onModels={(provider) => browseModels(provider)}
        onConnected={(connected) => {
          if (!w.chat)
            w.newChat(w.selected, {
              provider: connected.provider,
              model: connected.model,
            });
          w.setLeftOpen(false);
        }}
      />
      <div className="workspace-body">
        {w.leftOpen && (
          <button
            className="scrim navigation-scrim"
            aria-label="Close navigation backdrop"
            onClick={() => w.setLeftOpen(false)}
          />
        )}
        <aside
          id="workspace-navigation"
          inert={!w.leftOpen}
          aria-hidden={!w.leftOpen}
          className={`chat-sidebar ${w.leftOpen ? "is-open" : ""}`}
          aria-label="Conversations"
        >
          <div className="sidebar-mobile-header">
            <button
              className="icon-button"
              aria-label="Close sidebar"
              onClick={() => w.setLeftOpen(false)}
            >
              <X size={18} />
            </button>
          </div>
          {ai.connection && (
            <button className="new-chat-button" onClick={() => w.newChat()}>
              <SquarePen size={17} />
              New chat
              <Plus size={16} />
            </button>
          )}
          <div className="sidebar-section-label assistant-section-label">
            AI connections
          </div>
          <div className="provider-list">
            {aiProviders
              .filter((provider) =>
                ai.connections.some((c) => c.provider === provider.id),
              )
              .map((provider) => (
                <button
                  className={`provider-button ${ai.connections.some((c) => c.provider === provider.id) ? "is-connected" : ""}`}
                  key={provider.id}
                  aria-label={`${provider.name} connection settings`}
                  onClick={() => openAI(provider.id)}
                >
                  {provider.id === "local" ? (
                    <Cpu size={17} />
                  ) : (
                    <BrainCircuit size={17} />
                  )}
                  <span>{provider.name}</span>
                  {ai.connections.some((c) => c.provider === provider.id) ? (
                    <span className="status-dot online" />
                  ) : (
                    <ChevronRight size={13} />
                  )}
                </button>
              ))}
            <button
              className="provider-button"
              aria-label="Add AI connection"
              onClick={() => openAI("openrouter")}
            >
              <Plus size={17} />
              <span>Add connection</span>
            </button>
          </div>
          <div className="sidebar-section-label">
            Robots
            <button
              className="icon-button"
              aria-label="Discover another robot"
              onClick={() => {
                w.setDiscover(true);
                w.setLeftOpen(false);
              }}
            >
              <Plus size={15} />
            </button>
          </div>
          <div className="sidebar-robots">
            {w.robots
              .filter((r) => w.connected.includes(r.id))
              .map((robot) => (
                <button
                  key={robot.id}
                  className={`sidebar-robot ${robot.id === w.selected ? "selected" : ""}`}
                  aria-label={`Chat with ${robot.name}`}
                  onClick={() => {
                    w.setSelected(robot.id);
                    const chat = w.chats.find((c) => c.robotId === robot.id);
                    if (chat) w.setChatId(chat.id);
                    else w.newChat(robot.id);
                    w.setDiscover(false);
                    w.setLeftOpen(false);
                  }}
                >
                  <Bot size={18} />
                  <span>{robot.name}</span>
                  <span className="status-dot online" />
                </button>
              ))}
          </div>
          {ai.connection ? (
            <>
              <div className="sidebar-section-label history-title">Chats</div>
              <label className="chat-search">
                <Search size={14} />
                <input
                  aria-label="Search chats"
                  placeholder="Search chats"
                  value={w.search}
                  onChange={(e) => w.setSearch(e.target.value)}
                />
              </label>
              <div className="chat-history">
                {w.chats
                  .filter((c) =>
                    c.title.toLowerCase().includes(w.search.toLowerCase()),
                  )
                  .map((c) => (
                    <button
                      className={`history-item ${c.id === w.chatId ? "selected" : ""}`}
                      key={c.id}
                      onClick={() => {
                        w.setChatId(c.id);
                        w.setSelected(c.robotId || null);
                        w.setDiscover(false);
                        w.setLeftOpen(false);
                      }}
                    >
                      <MessageSquare size={14} />
                      <span>{c.title}</span>
                    </button>
                  ))}
              </div>
            </>
          ) : (
            <div className="sidebar-spacer" />
          )}
          <div className="sidebar-footer">
            <button onClick={() => setPackagesOpen(true)}><Box size={16} />Packages<ChevronRight size={14} /></button>
            <button
              aria-label="Robot connections"
              onClick={() => setRobotConnectionsOpen(true)}
            >
              <Link2 size={16} />
              Robot connections
              <ChevronRight size={14} />
            </button>
            <button
              onClick={() => {
                w.setDiscover(true);
                w.setLeftOpen(false);
              }}
            >
              <Wifi size={16} />
              Connect robot
              <Plus size={14} />
            </button>
            {w.selected && (
              <button
                aria-label="Robot details"
                onClick={() => {
                  w.setRightOpen(true);
                  w.setLeftOpen(false);
                }}
              >
                <Settings2 size={16} />
                Robot details
                <ChevronRight size={14} />
              </button>
            )}
            <button onClick={() => { setUpdatesOpen(true); w.setLeftOpen(false); }}><Download size={16} />Updates<ChevronRight size={14} /></button>
            <details className="connection-settings">
              <summary>
                <Settings2 size={15} />
                Connection settings
                <ChevronDown size={13} />
              </summary>
              <div className="settings-content">
                <label htmlFor="robot-endpoint">Robot WebSocket endpoint</label>
                <input
                  id="robot-endpoint"
                  aria-label="Robot WebSocket endpoint"
                  value={w.endpoint}
                  onChange={(e) => w.setEndpoint(e.target.value)}
                  spellCheck={false}
                />
              </div>
            </details>
            <span className="sidebar-session">
              <span
                className={`status-dot ${w.transport === "online" ? "online" : ""}`}
              />
              {w.mode === "simulator"
                ? "Simulator · No physical actions"
                : "Local workspace"}
            </span>
          </div>
        </aside>
        <main className="chat-main">
          <div className="chat-notifications">
            {w.error && (
              <div className="notification error" role="alert">
                <span>{w.error}</span>
                <button
                  className="icon-button"
                  aria-label="Dismiss error"
                  onClick={() => w.setError("")}
                >
                  <X size={16} />
                </button>
              </div>
            )}
            {w.notice && (
              <div className="notification" role="status">
                <span>{w.notice}</span>
                <button
                  className="icon-button"
                  aria-label="Dismiss notification"
                  onClick={() => w.setNotice("")}
                >
                  <X size={16} />
                </button>
              </div>
            )}
          </div>
          <div className="messages" aria-label="Chat">
            {w.discover || (!ai.connection && !w.selected) ? (
              <div className="connect-stage">
                <section
                  className={`connect-box ${w.transport === "scanning" ? "is-scanning" : ""}`}
                  aria-label="Robot discovery"
                >
                  <div className="connect-box-title">
                    <Wifi size={23} />
                    <h1>{noRobots ? "No robots found" : "Connect a robot"}</h1>
                  </div>
                  {noRobots ? (
                    <div className="discovery-empty" role="status">
                      <p>
                        Make sure your robot is online and on the same network
                        as this desktop.
                      </p>
                      <button className="discover-button" onClick={w.scan}>
                        Search again
                        <Radio size={15} />
                      </button>
                    </div>
                  ) : w.transport === "online" ? (
                    <div className="discovery-results">
                      <div className="results-heading">
                        <span>
                          {w.robots.length}{" "}
                          {w.robots.length === 1 ? "robot" : "robots"} found
                          {w.mode === "simulator" && (
                            <span className="simulation-badge">Simulator</span>
                          )}
                        </span>
                        <button
                          className="icon-button"
                          aria-label="Scan again"
                          onClick={w.scan}
                        >
                          <Radio size={15} />
                        </button>
                      </div>
                      {w.robots.map((robot) => (
                        <div className="robot-result" key={robot.id}>
                          <Bot size={18} />
                          <strong>{robot.name}</strong>
                          <button
                            className="connect-button"
                            disabled={!!w.connecting}
                            onClick={() => w.connect(robot)}
                          >
                            {w.connecting === robot.id ? (
                              <span className="spinner" />
                            ) : (
                              <>
                                Connect
                                <ArrowRight size={14} />
                              </>
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <button
                      className="discover-button"
                      onClick={w.scan}
                      disabled={w.transport === "scanning"}
                    >
                      {w.transport === "scanning" ? (
                        <>
                          <span className="spinner" />
                          Scanning…
                        </>
                      ) : (
                        <>
                          Discover robots
                          <ArrowRight size={16} />
                        </>
                      )}
                    </button>
                  )}
                </section>
              </div>
            ) : !ai.connection ? (
              <div className="ai-empty">
                <Wifi size={25} />
                <span>{w.active?.name || "Robot"} connected</span>
                <button onClick={() => openAI()}>
                  <BrainCircuit size={16} />
                  Connect AI
                  <ChevronRight size={14} />
                </button>
              </div>
            ) : w.chat?.messages.length ? (
              <div className="message-column">
                {w.chat.messages.map((message) => (
                  <div className={`message ${message.role}`} key={message.id}>
                    <div>
                      {message.role === "tool" ? (
                        <details className="tool-trace">
                          <summary>
                            <Activity size={14} />
                            Tool result
                            <ChevronDown size={13} />
                          </summary>
                          <pre>{message.text}</pre>
                          {message.image && <Image unoptimized width={640} height={480} src={message.image} alt="Robot camera observation" />}
                        </details>
                      ) : (
                        <>
                          {message.role === "assistant" && (
                            <strong>{message.model || selection?.model}</strong>
                          )}
                          <p>{message.text}</p>
                        </>
                      )}
                    </div>
                  </div>
                ))}
                {ai.pending && (
                  <div className="thinking">
                    <span className="spinner" />
                    {ai.stopping ? "Stopping…" : "Thinking…"}
                  </div>
                )}
                <div ref={bottom} />
              </div>
            ) : null}
          </div>
          {ai.connection && (
            <div className="composer-area">
              {!available && (
                <p className="model-unavailable" role="status">
                  This chat’s model is disconnected. Choose another model to
                  continue.
                </p>
              )}
              {ai.error && !aiOpen && (
                <p className="provider-error" role="alert">
                  {ai.error}
                </p>
              )}
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendMessage();
                }}
              >
                <textarea
                  aria-label="Message your robot"
                  placeholder="Message…"
                  value={w.draft}
                  onChange={(e) => w.setDraft(e.target.value)}
                  disabled={ai.pending}
                  rows={2}
                  maxLength={4000}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendMessage();
                    }
                  }}
                />
                <div className="composer-bottom">
                  <div className="tools-wrapper">
                    <button
                      className="composer-tools"
                      type="button"
                      aria-expanded={toolsOpen}
                      onClick={() => setToolsOpen((v) => !v)}
                    >
                      <Plus size={17} />
                      Tools
                    </button>
                    {toolsOpen && (
                      <div className="tools-menu">
                        <label className="robot-tools-switch">
                          <span>
                            <Sparkles size={16} />
                            <span>
                              Robot tools
                              <small>Observations and robot execution</small>
                            </span>
                          </span>
                          <input
                            type="checkbox"
                            role="switch"
                            aria-label="Robot tools"
                            checked={toolsEnabled}
                            disabled={ai.pending}
                            onChange={(e) => {
                              const id = w.chatId || w.newChat();
                              w.setChatTools(id, e.target.checked);
                            }}
                          />
                        </label>

                        <button
                          type="button"
                          disabled={w.transport === "scanning"}
                          onClick={() => {
                            w.setDiscover(true);
                            w.scan();
                            setToolsOpen(false);
                          }}
                        >
                          <Wifi size={16} />
                          Discover robots
                        </button>
                        <button
                          type="button"
                          disabled={!w.selected || w.pending}
                          onClick={() => {
                            void w.runtime.refresh();
                            setToolsOpen(false);
                          }}
                        >
                          <Activity size={16} />
                          System check
                        </button>
                        <button
                          type="button"
                          disabled={!w.selected}
                          onClick={openControls}
                        >
                          <Settings2 size={16} />
                          {"Robot workspace"}
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="chat-model-picker">
                    <button
                      type="button"
                      className="model-picker-trigger"
                      role="combobox"
                      aria-label="Chat model"
                      aria-haspopup="dialog"
                      aria-expanded={modelPickerOpen}
                      aria-controls="chat-model-picker"
                      data-selection={
                        selection ? JSON.stringify(selection) : ""
                      }
                      disabled={ai.pending || ai.busy}
                      onClick={() => browseModels()}
                      title={
                        selection
                          ? `${providerName} · ${selection.model}`
                          : "Choose a model"
                      }
                    >
                      <span className="model-provider-mark">
                        {providerName?.slice(0, 1) || "?"}
                      </span>
                      <span>
                        {selectedModel?.name ||
                          selection?.model ||
                          "Choose a model"}
                      </span>
                      <ChevronDown size={13} />
                    </button>
                    <button
                      type="button"
                      className={`default-model-button ${isDefault ? "is-default" : ""}`}
                      aria-label={
                        isDefault
                          ? "Default for new chats"
                          : "Set as default for new chats"
                      }
                      title={
                        isDefault
                          ? "Default for new chats"
                          : "Set as default for new chats"
                      }
                      disabled={
                        !available || isDefault || ai.busy || ai.pending
                      }
                      onClick={() => {
                        if (selection) void ai.setDefault(selection);
                      }}
                    >
                      <Star
                        size={14}
                        fill={isDefault ? "currentColor" : "none"}
                      />
                    </button>
                  </div>
                  {ai.pending ? (
                    <button
                      type="button"
                      className="send-button stop-response-button"
                      aria-label={
                        ai.stopping ? "Stopping response" : "Stop response"
                      }
                      disabled={ai.stopping}
                      onClick={() => void ai.stop()}
                    >
                      {ai.stopping ? (
                        <span className="spinner" />
                      ) : (
                        <Square size={14} fill="currentColor" />
                      )}
                    </button>
                  ) : (
                    <button
                      className="send-button"
                      aria-label="Send message"
                      disabled={!w.draft.trim() || !available}
                    >
                      <ArrowUp size={20} />
                    </button>
                  )}
                </div>
              </form>
            </div>
          )}
        </main>
        <RobotDetails key={w.selected || "no-robot"} w={w} onPackages={() => { w.setRightOpen(false); setPackagesOpen(true); }} />
      </div>
    </div>
  );
}

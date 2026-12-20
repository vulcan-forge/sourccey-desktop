"use client";
import { CircleUserRound, PanelRight, PanelRightClose } from "lucide-react";
import { robotCommand } from "./robot-sections";
import { BackButton } from "./back-button";
import { workspaceFetch } from "../lib/transport";
import { HarnessTrace } from "@/workspace/harness/trace";
import { AIConnections } from "@/workspace/components/ai-connections";
import {
  Activity,
  ArrowRight,
  ArrowUp,
  Bot,
  BrainCircuit,
  ChevronDown,
  Menu,
  Plus,
  Radio,
  Settings2,
  Sparkles,
  Square,
  Star,
  Wifi,
  X,
} from "@/workspace/components/icons";
import { ModelPicker } from "@/workspace/components/model-picker";
import { Packages } from "@/workspace/components/packages";
import { RobotConnections } from "@/workspace/components/robot-connections";
import { RobotDetails } from "@/workspace/components/robot-details";
import { useAIConnection } from "@/workspace/hooks/use-ai-connection";
import { useRobotWorkspace } from "@/workspace/hooks/use-robot-workspace";
import {
  aiProviders,
  type AIProviderId,
  type AISelection,
} from "@/workspace/lib/ai";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { useMobileNavigation } from "@/workspace/hooks/use-mobile-navigation";
import { SimpleNavigation } from "./simple-navigation";
import { Updates } from "./updates";
import { WorkspaceSettings } from "./workspace-settings";

export function Workspace() {
  const mobileNavigation = useMobileNavigation();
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
        c.models.some((m) => m.id === selection.model)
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountMode, setAccountMode] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [externalOnly, setExternalOnly] = useState(false);
  const [robotConnectionsOpen, setRobotConnectionsOpen] = useState(false);
  const { setDiscover, setError } = w;
  const { setLeftOpen, setRightOpen, setRobotView, setCamera } = w;
  useEffect(() => {
    if (!isTauri()) return;
    const panel = listen<string>("workspace-panel", ({ payload }) => {
      setLeftOpen(false);
      setAiOpen(false);
      setSettingsOpen(false);
      setPackagesOpen(false);
      setUpdatesOpen(false);
      setRobotConnectionsOpen(false);
      if (payload === "llms") setAiOpen(true);
      setRightOpen(false);
      if (["status","cameras","lidar","drive","teleoperator","qa","calibration","images"].includes(payload)) {
        setRobotView(payload);
        setCamera("all");
        setRightOpen(true);
      }
      if (payload === "navigation") setLeftOpen(true);
      if (payload === "robots") setDiscover(true);
      if (payload === "chat") setDiscover(false);
      if (payload === "settings") setSettingsOpen(true);
      if (payload === "packages") setPackagesOpen(true);
      if (payload === "updates") setUpdatesOpen(true);
    });
    const error = listen<string>("workspace-tool-error", ({ payload }) =>
      setError(payload)
    );
    return () => {
      void panel.then((stop) => stop());
      void error.then((stop) => stop());
    };
  }, [setLeftOpen, setDiscover, setRightOpen, setError, setRobotView, setCamera]);

  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelFilter, setModelFilter] = useState<AIProviderId | null>(null);
  const selectedProvider = ai.connections.find(
    (c) => c.provider === selection?.provider
  );
  const selectedModel = selectedProvider?.models.find(
    (m) => m.id === selection?.model
  );
  const providerName = aiProviders.find(
    (p) => p.id === selection?.provider
  )?.name;
  const toolsEnabled = w.chat?.toolsEnabled ?? Boolean(w.selected);
  const browseModels = (provider: AIProviderId | null = null) => {
    setModelFilter(provider);
    setModelPickerOpen(true);
  };
  const [aiProvider, setAiProvider] = useState<AIProviderId>("codex");
  const [toolsOpen, setToolsOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const messageCount = w.chat?.messages.length;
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
    provider: AIProviderId = ai.connection?.provider || "codex"
  ) => {
    setAccountMode(false);
    setAiProvider(provider);
    setAiOpen(true);
  };
  const openControls = () => {
    w.setControls(false);
    w.setRobotView("drive");
    w.setRightOpen(true);
    setToolsOpen(false);
  };
  useEffect(() => {
    if (!w.selected || !isTauri()) return;
    return () => {
      void workspaceFetch("/api/robots/companion", {method:"POST", body:JSON.stringify({robot:null})}).catch(()=>{});
    };
  }, [w.selected]);
  const sendMessage = async () => {
    const text = w.draft.trim();
    if (!text || ai.pending) return;
    const command = robotCommand(text);
    if (command && w.selected && w.connected.includes(w.selected)) {
      w.setDraft("");
      if (command.view === "stop") {
        void w.runtime.run("stop_robot");
      } else {
        w.setControls(false);
        w.setCamera(command.camera);
        w.setRobotView(command.view);
        w.setRightOpen(true);
      }
      return;
    }
    if (!available || !selection) {
      openAI();
      return;
    }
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
        toolsEnabled
      );
      w.applyToolResults(reply.tools);
      if (
        reply.tools.some((tool) =>
          [
            "set_ai_default",
            "refresh_ai_models",
            "disconnect_ai_provider",
          ].includes(tool.name)
        )
      )
        void ai.reload();
      w.appendMessages(id, [
        ...reply.tools.map((tool) => ({
          role: "tool" as const,
          text: `${tool.name}\n${JSON.stringify(tool.result && typeof tool.result === "object" && "jpegBase64" in tool.result ? { ...tool.result, jpegBase64: "[JPEG frame]" } : tool.result, null, 2)}`,
          image:
            tool.result &&
            typeof tool.result === "object" &&
            "jpegBase64" in tool.result &&
            typeof tool.result.jpegBase64 === "string"
              ? `data:image/jpeg;base64,${tool.result.jpegBase64}`
              : undefined,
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
          : "The AI provider could not reply."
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
            onClick={() => w.setLeftOpen((value) => !value)}
          >
            <Menu size={20} />
          </button>
          <button
            className="brand"
            aria-label="Vulcan Studio home"
            onClick={() => w.setDiscover(true)}
          >
            <Image
              src="/brand/vulcan-robotics.png"
              width={40}
              height={46}
              alt=""
              priority
            />
            <span>Vulcan Studio</span>
          </button>
        </div>
        <div className="app-header-status">
          {w.selected && w.connected.includes(w.selected) && !w.discover && (
            <button className="icon-button inspector-toggle" title="Robot details"
              aria-label={w.rightOpen ? "Hide robot details" : "Show robot details"}
              aria-expanded={w.rightOpen}
              onClick={() => {w.setControls(false); w.setRightOpen(!w.rightOpen);}}>
              {w.rightOpen ? <PanelRightClose size={20}/> : <PanelRight size={20}/>}
            </button>
          )}
          <button className="account-avatar" aria-label="Vulcan account" title="Sign in or sign up"
            onClick={() => {setAccountMode(true); setAiOpen(true);}}>
            <CircleUserRound size={23} strokeWidth={1.6}/>
          </button>
        </div>
      </header>
      <Updates
        open={updatesOpen}
        onOpen={() => setUpdatesOpen(true)}
        onClose={() => {
          setUpdatesOpen(false);
          setSettingsOpen(true);
        }}
      />
      <Packages
        open={packagesOpen}
        onClose={() => {
          setPackagesOpen(false);
          setSettingsOpen(true);
        }}
      />
      <WorkspaceSettings
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onPackages={() => {
          setSettingsOpen(false);
          setPackagesOpen(true);
        }}
        onUpdates={() => {
          setSettingsOpen(false);
          setUpdatesOpen(true);
        }}
      />
      <RobotConnections
        open={robotConnectionsOpen}
        externalOnly={externalOnly}
        onClose={() => {
          setRobotConnectionsOpen(false);
          if(externalOnly){setExternalOnly(false);setAiOpen(true);}
          else setSettingsOpen(true);
        }}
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
        ai={ai}
        accountOnly={accountMode}
        onExternal={()=>{setExternalOnly(true);setRobotConnectionsOpen(true);}}
        open={aiOpen}
        initialProvider={aiProvider}
        onClose={() => setAiOpen(false)}
        onModels={(provider) => browseModels(provider)}
        onConnected={(connected) => {
          if (w.chatId) {
            w.setChatModel(w.chatId, {provider:connected.provider,model:connected.model});
            w.setDiscover(false);
          } else w.newChat(w.selected, {
              provider: connected.provider,
              model: connected.model,
            });
          w.setLeftOpen(false);
        }}
      />
      <div className="workspace-body">
        <aside
          id="workspace-navigation"
          inert={!w.leftOpen}
          aria-hidden={!w.leftOpen}
          className={`chat-sidebar ${w.leftOpen ? "is-open" : ""}`}
          aria-label="Workspace navigation"
        >
          <SimpleNavigation
            robots={w.connected.map(id => ({id, name:w.robots.find(r=>r.id===id)?.name || id}))}
            selected={w.selected}
            onSelect={w.selectRobot}
            onNewChat={() => w.newChat()}
            onLLMs={() => {
              w.setLeftOpen(false);
              openAI();
            }}
            onRobots={() => {
              w.setDiscover(true);
              w.setRightOpen(false);
              w.setLeftOpen(false);
            }}
            onSettings={() => {
              w.setLeftOpen(false);
              setSettingsOpen(true);
            }}
          />
        </aside>
        <main className="chat-main" inert={mobileNavigation && w.leftOpen} aria-hidden={mobileNavigation && w.leftOpen}>
          <div className="chat-notifications">
            {w.error && (
              <div className="notification error" role="alert">
                <span>{w.error}</span>
                  {w.error.includes("Link Vulcan") && (
                    <button type="button" onClick={() => { w.setError(""); openAI(); }}>Open Agents</button>
                  )}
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
                    {(w.fromRobots || w.transport !== "offline" || w.chatId || w.selected || w.error) && (
                      <BackButton
                        label="Back from robot discovery"
                        disabled={!!w.connecting && !!w.connected.length}
                        onClick={w.backFromDiscovery}
                      />
                    )}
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
                          disabled={!!w.connecting}
                          aria-label="Scan again"
                          onClick={w.scan}
                        >
                          <Radio size={15} />
                        </button>
                      </div>
                      {w.robots.map((robot) => (
                        <div className="robot-result" key={robot.id}>
                          <Bot size={18} />
                          <strong>{robot.name}{robot.kioskVersion && <small> · v{robot.kioskVersion}</small>}</strong>
                          <button
                            className="connect-button"
                            disabled={!!w.connecting}
                            onClick={() => w.connected.includes(robot.id) ? w.selectRobot(robot.id) : w.connect(robot)}
                          >
                            {w.connecting === robot.id ? (
                              <><span className="spinner" /> Connecting…</>
                            ) : (
                              <>
                                {w.connected.includes(robot.id) ? "Open" : "Connect"}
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
                          <HarnessTrace text={message.text} />
                          {message.image && (
                            <Image
                              unoptimized
                              width={640}
                              height={480}
                              src={message.image}
                              alt="Robot camera observation"
                            />
                          )}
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
          {!w.discover && (w.selected || ai.connection) && (
            <div className="composer-area">
              {ai.connection && !available && (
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
                  placeholder={ai.connection ? "Message…" : "Ask for status, cameras or controls…"}
                  value={w.draft}
                  onChange={(e) => w.setDraft(e.target.value)}
                  disabled={ai.pending}
                  rows={2}
                  maxLength={4000}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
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
                              <small>Read-only discovery, status and logs</small>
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
                  {!ai.connection ? (
                    <button type="button" className="agent-inline" onClick={() => openAI()}>
                      <BrainCircuit size={16}/>Connect an agent
                    </button>
                  ) : <div className="chat-model-picker">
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
                  </div>}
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
                      disabled={!w.draft.trim() || (!!ai.connection && !available)}
                    >
                      <ArrowUp size={20} />
                    </button>
                  )}
                </div>
              </form>
            </div>
          )}
        </main>
        <RobotDetails
          key={w.selected || "no-robot"}
          w={w}
          onLLMs={() => openAI()}
          onMCP={() => setRobotConnectionsOpen(true)}
          onPackages={() => {
            w.setRightOpen(false);
            setPackagesOpen(true);
          }}
        />
      </div>
    </div>
  );
}

"use client";
import {hardwareSnapshot,robotIdentity} from "../components/station-overview";
import {lidarSummary} from "../components/manual-instruments";
import {useStudioCommands} from "../components/studio-commands";
import {useStudioTabs} from "../components/studio-tabs";
import { useRobotActivity } from "../components/robot-activity";
import { workspaceFetch, desktopInfo, socketEndpoint } from "@/workspace/lib/transport";
import { nativeLinks, mergeDiscovery } from "../lib/native-link";
import { useRobotRuntime } from "./use-robot-runtime";
import { isTauri } from "@tauri-apps/api/core";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  currentRobotEndpoint,
  serverRobotEndpoint,
  subscribeToPage,
} from "@/workspace/lib/robot-endpoint";
import type { AISelection } from "@/workspace/lib/ai";
import { parseEvent, type Robot } from "@/workspace/lib/protocol";

type Message = {
  usage?:{input:number;output:number};
  id: string;
  role: "user" | "assistant" | "tool";
  phase?: string;
  at?: number;
  text: string;
  model?: string;
  image?: string;
};
type Chat = {
  id: string;
  robotId: string;
  title: string;
  messages: Message[];
  ai?: AISelection;
  toolsEnabled?: boolean;
};
const uid = () => crypto.randomUUID();

export function useRobotWorkspace(defaultAI?: AISelection) {
  const defaultEndpoint = useSyncExternalStore(
    subscribeToPage,
    currentRobotEndpoint,
    serverRobotEndpoint,
  );
  const [endpointOverride, setEndpoint] = useState<string | null>(null);
  const endpoint = endpointOverride ?? defaultEndpoint;
  useEffect(() => {
    if (isTauri()) void desktopInfo().then(info => setEndpoint(info.endpoint)).catch(() => {});
  }, []);
  const [transport, setTransport] = useState<"offline" | "scanning" | "online">(
    "offline",
  );
  const [robots, setRobots] = useState<Robot[]>([]);
  const [connected, setConnected] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [stopped, setStopped] = useState<string[]>([]);
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [discover, setDiscover] = useState(true);
  const [fromRobots, setFromRobots] = useState(false);
  const [leftOpen, setLeftOpen] = useState(false);
  const [robotView, setRobotView] = useState("drive");
  const [camera, setCamera] = useState("all");
  const [rightOpen, setRightOpen] = useState(false);
  const [controls, setControls] = useState(false);
  const studio = useStudioTabs(selected && connected.includes(selected) ? selected : null,robotView,setRobotView,setRightOpen);
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState(false);
  const [mode, setMode] = useState("local");
  const [lastSeen, setLastSeen] = useState<Record<string, number>>({});
  const [now, setNow] = useState(0);
  const socket = useRef<WebSocket | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestTimers = useRef(
    new Map<string, ReturnType<typeof setTimeout>>(),
  );
  const pendingRequests = useRef(
    new Map<string, { chatId: string; robotId: string }>(),
  );
  const connectingRequest = useRef<{id:string; robot:string} | null>(null);
  const connectingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedId=useRef(selected);
  useEffect(()=>{selectedId.current=selected;},[selected]);
  const active = robots.find((r) => r.id === selected);
  const runtime = useRobotRuntime(selected, rightOpen, rightOpen && robotView === "status");
  const activity = useRobotActivity(selected, runtime.fresh && runtime.snapshot?.robotId === selected,
    runtime.snapshot?.robotId === selected ? runtime.connection?.hostControl : undefined);
  const studioCommand=useStudioCommands(studio,selected && connected.includes(selected)?selected:null,
    robotView,rightOpen,camera,setCamera,activity.clear,()=>{
      const same=runtime.snapshot?.robotId===selected;
      const link=same ? runtime.connection : undefined;
      const fresh=same && runtime.fresh;
      const obs=link?.observation;
      return {...hardwareSnapshot(obs?.telemetry,fresh,obs?.state),identity:robotIdentity(active),
        protocol:link?.protocolVersion,commandPort:link?.commandPort??active?.commandPort,
        observationPort:link?.observationPort??active?.observationPort,
        activeOperation:same ? runtime.snapshot?.activeOperation : null,
        actionsEnabled:fresh ? link?.hostControl?.actions_enabled : null,
        lidar:fresh ? lidarSummary(obs?.telemetry.lidar,obs?.state) : null};
    });
  const chat = chats.find((c) => c.id === chatId);
  const isStopped = !!selected && stopped.includes(selected);
  const local = nativeLinks(isTauri(), robots, connected);
  const nativeSession = local.some(robot=>robot.id===selected);
  const retained = useRef(local);
  useEffect(() => { retained.current = local; }, [local]);
  const stale = nativeSession ? !runtime.fresh || runtime.snapshot?.robotId !== selected :
    !!selected && (!lastSeen[selected] || now - lastSeen[selected] > 6000);
  const ready =
    (nativeSession || transport === "online") &&
    !!selected &&
    connected.includes(selected) &&
    !stale;

  // Native sessions recover independently in the worker. A missed status
  // poll must never create a second connect attempt or reopen a closed link.
  const clearRequests = useCallback(() => {
    requestTimers.current.forEach(clearTimeout);
    requestTimers.current.clear();
    pendingRequests.current.clear();
    setPending(false);
  }, []);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    const keepalive = setInterval(() => {
      const ws = socket.current;
      if (ws?.readyState === WebSocket.OPEN && !ws.bufferedAmount)
        ws.send(JSON.stringify({type:"ping"}));
    }, 15000);
    const timers = requestTimers.current;
    return () => {
      clearInterval(interval);
      clearInterval(keepalive);
      if (timeout.current) clearTimeout(timeout.current);
      if (connectingTimer.current) clearTimeout(connectingTimer.current);
      timers.forEach(clearTimeout);
      if (socket.current) {
        socket.current.onclose = null;
        socket.current.close();
      }
    };
  }, []);

  const transmit = (data: object) => {
    if (socket.current?.readyState !== WebSocket.OPEN) {
      setError("Local connection is offline. Discover robots to reconnect.");
      return false;
    }
    socket.current.send(JSON.stringify(data));
    return true;
  };
  const newChat = (robotId = selected, initialAI = defaultAI, preserveDraft = false) => {
    const id = uid();
    setChats((prev) => [
      {
        id,
        robotId: robotId || "",
        title: "New conversation",
        messages: [],
        ai: initialAI
          ? { provider: initialAI.provider, model: initialAI.model, effort: initialAI.effort, fast: initialAI.fast }
          : undefined,
      },
      ...prev,
    ]);
    setChatId(id);
    if (!preserveDraft) setDraft("");
    setDiscover(false);
    setLeftOpen(false);
    return id;
  };
  const selectRobot = (id: string) => {
    if (!connected.includes(id)) return;
    setControls(false);
    setRightOpen(false);
    setRobotView("drive");
    setCamera("all");
    setSelected(id);
    if (id !== selected) {
      const existing = chats.find(c => c.robotId === id);
      if (existing) {
        setChatId(existing.id);
        setDraft("");
      } else newChat(id);
    }
    setDiscover(false);
    setLeftOpen(window.innerWidth > 900);
  };
  const setChatModel = (id: string, ai: AISelection) =>
    setChats((prev) => prev.map((c) => (c.id === id ? { ...c, ai } : c)));
  const setChatTools = (id: string, toolsEnabled: boolean) =>
    setChats((prev) =>
      prev.map((c) => (c.id === id ? { ...c, toolsEnabled } : c)),
    );
  const appendMessages = (id: string, additions: Omit<Message, "id">[]) => {
    setChats((prev) =>
      prev.map((c) =>
        c.id === id
          ? {
              ...c,
              title: c.messages.length
                ? c.title
                : additions.find((m) => m.role === "user")?.text.slice(0, 32) ||
                  c.title,
              messages: [
                ...c.messages,
                ...additions.map((m) => ({ at:Date.now(), ...m, id: uid() })),
              ],
            }
          : c,
      ),
    );
  };
  const scanRevision = useRef(0);
  const cancelConnection = () => {
    const pending = connectingRequest.current;
    if (!pending) return;
    connectingRequest.current = null;
    if (connectingTimer.current) clearTimeout(connectingTimer.current);
    setConnecting(null);
    setError("");
    // The native bridge processes requests in order. Close only this pending
    // robot on the same socket, even if its response arrives after Cancel.
    const ws = socket.current;
    if (ws?.readyState === WebSocket.OPEN)
      ws.send(JSON.stringify({type:"disconnect",robotId:pending.robot}));
  };
  const backFromDiscovery = () => {
    cancelConnection();
    ++scanRevision.current;
    if (connectingTimer.current) clearTimeout(connectingTimer.current);
    connectingRequest.current = null;
    setConnecting(null);
    setError("");
    if (!connected.length) {
      if (timeout.current) clearTimeout(timeout.current);
      const ws = socket.current;
      socket.current = null;
      if (ws) {
        ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null;
        ws.close();
      }
      setRobots([]);
      setTransport("offline");
    }
    setDiscover(!selected && !chatId);
    if (fromRobots) setRightOpen(true);
    setFromRobots(false);
  };
  const scan = async () => {
    // Refresh the current socket without tearing down connected robots.
    if (connected.length && socket.current?.readyState === WebSocket.OPEN) {
      setTransport("scanning");
      setError("");
      if (timeout.current) clearTimeout(timeout.current);
      timeout.current = setTimeout(() => {
        setTransport("online");
        setError("Discovery timed out. Your current connection is still open.");
      }, 10000);
      socket.current.send(JSON.stringify({type:"discover"}));
      return;
    }
    const revision = ++scanRevision.current;
    try {
      const response = await workspaceFetch("/api/robots/session", {
        headers: { "x-vulcan-request": "1" },
        credentials: "same-origin",
      });
      if (revision !== scanRevision.current) return;
      if (!response.ok) throw new Error();
    } catch {
      if (revision !== scanRevision.current) return;
      setError("The robot workspace is unavailable. Try again shortly.");
      return;
    }
    let url: URL;
    try {
      url = new URL(endpoint);
      if (
        !["ws:", "wss:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        throw new Error();
    } catch {
      setError(
        "Enter a valid ws:// or wss:// endpoint without embedded credentials.",
      );
      return;
    }
    if (!isTauri() && location.protocol === "https:" && url.protocol !== "wss:") {
      setError("This HTTPS page needs a secure wss:// robot endpoint.");
      return;
    }
    let socketUrl: string;
    try { socketUrl = await socketEndpoint(url.toString()); }
    catch {
      if (revision === scanRevision.current) setError("The desktop connection could not start. Restart the app and try again.");
      return;
    }
    if (revision !== scanRevision.current) return;
    if (socket.current) {
      socket.current.onclose = null;
      socket.current.close();
    }
    clearRequests();
    if (timeout.current) clearTimeout(timeout.current);
    if (connectingTimer.current) clearTimeout(connectingTimer.current);
    connectingRequest.current = null;
    setConnecting(null);
    setTransport("scanning");
    setError("");
    setRobots(retained.current);
    setConnected(retained.current.map(robot=>robot.id));
    if (!nativeSession) {
      setSelected(null);
      setControls(false);
    }
    const ws = new WebSocket(socketUrl);
    socket.current = ws;
    timeout.current = setTimeout(() => {
      ws.close();
      setTransport("offline");
      setError(
        "Discovery timed out. Check that your local robot service is running.",
      );
    }, 15000);
    ws.onopen = () => ws.send(JSON.stringify({ type: "discover" }));
    ws.onmessage = (event) => {
      if (socket.current !== ws) return;
      const data = parseEvent(event.data);
      if (!data) return;
      if (data.type === "discovered") {
        if (timeout.current) clearTimeout(timeout.current);
        setTransport("online");
        setRobots(mergeDiscovery(data.robots!,retained.current));
        setMode(data.mode || "local");
      } else if (data.type === "connected" && data.robotId) {
        const attempt = connectingRequest.current;
        if (!attempt || attempt.robot !== data.robotId || (data.requestId && data.requestId !== attempt.id)) return;
        connectingRequest.current = null;
        if (connectingTimer.current) clearTimeout(connectingTimer.current);
        setConnecting(null);
        setConnected((prev) => [...new Set([...prev, data.robotId!])]);
        setFromRobots(false);
        setSelected(data.robotId);
        setLastSeen((prev) => ({ ...prev, [data.robotId!]: Date.now() }));
        setNow(Date.now());
        newChat(data.robotId, defaultAI, true);
        setRobotView("drive");
        setCamera("all");
        setRightOpen(false);
        setLeftOpen(window.innerWidth > 900);
        setNotice("");
      } else if (data.type === "telemetry" && data.robot) {
        setRobots((prev) =>
          prev.map((r) => (r.id === data.robot!.id ? data.robot! : r)),
        );
        setLastSeen((prev) => ({ ...prev, [data.robot!.id]: Date.now() }));
        setStopped((prev) =>
          data.status === "stopped"
            ? [...new Set([...prev, data.robot!.id])]
            : prev.filter((id) => id !== data.robot!.id),
        );
      } else if (data.type === "disconnected" && data.robotId) {
        setConnected((prev) => prev.filter((id) => id !== data.robotId));
        if (selectedId.current !== data.robotId) return;
        setSelected(null);
        setRightOpen(false);
        setDiscover(true);
        setControls(false);
      } else if (["reply", "ack", "error"].includes(data.type)) {
        // Older bridges omit both identifiers when a discovery entry expires.
        const attempt = connectingRequest.current;
        if (data.type === "error" && attempt &&
            (!data.requestId || data.requestId === attempt.id) &&
            (!data.robotId || data.robotId === attempt.robot)) {
          connectingRequest.current = null;
          if (connectingTimer.current) clearTimeout(connectingTimer.current);
          setConnecting(null);
        }
        const request = data.requestId
          ? pendingRequests.current.get(data.requestId)
          : undefined;
        if (request && data.requestId) {
          clearTimeout(requestTimers.current.get(data.requestId));
          requestTimers.current.delete(data.requestId);
          pendingRequests.current.delete(data.requestId);
          setPending(pendingRequests.current.size > 0);
          setChats((prev) =>
            prev.map((c) =>
              c.id === request.chatId
                ? {
                    ...c,
                    messages: [
                      ...c.messages,
                      {
                        id: uid(),
                        role: data.type === "reply" ? "assistant" : "tool",
                        text: data.message || "Request acknowledged.",
                      },
                    ],
                  }
                : c,
            ),
          );
          if (data.type === "ack" && data.action === "stop")
            setStopped((prev) => [...new Set([...prev, request.robotId])]);
          if (data.type === "ack" && data.action === "resume")
            setStopped((prev) => prev.filter((id) => id !== request.robotId));
        }
        if (
          data.type === "ack" &&
          ["stop", "resume"].includes(data.action || "")
        )
          setNotice(data.message || "Command confirmed.");
        if (data.type === "error")
          setError(data.message || "The robot service rejected this request.");
      }
    };
    ws.onerror = () => {
      if (socket.current === ws && !retained.current.length) setError("Couldn’t reach the robot service. Check the endpoint and make sure the robot bridge is running.");
    };
    ws.onclose = () => {
      if (socket.current !== ws) return;
      if (timeout.current) clearTimeout(timeout.current);
      if (connectingTimer.current) clearTimeout(connectingTimer.current);
      clearRequests();
      setTransport("offline");
      connectingRequest.current = null;
      setConnecting(null);
      const ids=retained.current.map(robot=>robot.id);
      setConnected(ids);
      if (ids.length) {
        setSelected(id=>id && ids.includes(id) ? id : null);
        setNotice("Discovery offline. Check live status in Controls.");
        return;
      }
      setSelected(null);
      setRightOpen(false);
      setDiscover(true);
      setControls(false);
      setError("Connection closed. Discover robots to reconnect.");
    };
  };
  const connect = (robot: Robot) => {
    setError("");
    if (connectingRequest.current) return;
    const requestId = uid();
    connectingRequest.current = {id:requestId, robot:robot.id};
    setConnecting(robot.id);
    if (!transmit({ type: "connect", robotId: robot.id, requestId })) {
      connectingRequest.current = null;
      setConnecting(null);
      return;
    }
    connectingTimer.current = setTimeout(() => {
      if (connectingRequest.current?.id !== requestId) return;
      connectingRequest.current = null;
      setConnecting(null);
      if (socket.current?.readyState === WebSocket.OPEN)
        socket.current.send(JSON.stringify({type:"disconnect",robotId:robot.id}));
      // Don't allow a late native reply to select a robot after a retry.
      if (!connected.length && socket.current) {
        socket.current.onclose = null;
        socket.current.close();
        socket.current = null;
        setTransport("offline");
      }
      setError("Connection timed out. Check the robot host and your Vulcan account, then scan again.");
    }, 25000);
  };
  const request = (type: "chat" | "command", value: string) => {
    if (!ready || !chat || pending) return;
    const id = uid();
    if (
      !transmit({
        type,
        robotId: selected,
        requestId: id,
        ...(type === "chat" ? { message: value } : { action: value }),
      })
    )
      return;
    pendingRequests.current.set(id, { chatId: chat.id, robotId: selected! });
    setPending(true);
    requestTimers.current.set(
      id,
      setTimeout(() => {
        pendingRequests.current.delete(id);
        requestTimers.current.delete(id);
        setPending(pendingRequests.current.size > 0);
        setError(
          "Request timed out. Check the connection before trying again.",
        );
      }, 10000),
    );
    setChats((prev) =>
      prev.map((c) =>
        c.id === chat.id
          ? {
              ...c,
              title: c.messages.length ? c.title : value.slice(0, 32),
              messages: [
                ...c.messages,
                {
                  id: uid(),
                  role: "user",
                  text: type === "chat" ? value : `Run tool: ${value}`,
                },
              ],
            }
          : c,
      ),
    );
    if (type === "chat") setDraft("");
  };
  const stop = () => {
    if (!selected || !connected.includes(selected)) return;
    // Stop always bypasses pending chat/tool requests.
    if (
      transmit({
        type: "command",
        robotId: selected,
        requestId: uid(),
        action: "stop",
      })
    )
      setNotice("Stop requested. Waiting for telemetry confirmation.");
  };

  const disconnect = () => {
    if (selected && nativeSession && socket.current?.readyState!==WebSocket.OPEN)
      void runtime.run("disconnect_robot");
    else if (selected) transmit({ type: "disconnect", robotId: selected });
    setConnected((prev) => prev.filter((id) => id !== selected));
    setSelected(null);
    setRightOpen(false);
    setDiscover(true);
    setRightOpen(false);
    setControls(false);
  };
  const applyToolResults = (tools: { name: string; result: unknown }[]) => {
    for (const tool of tools) {
      if (!tool.result || typeof tool.result !== "object") continue;
      const result = tool.result as { error?: string; robotId?: string; robots?: Robot[]; connection?: unknown };
      if (result.error) continue;
      if (tool.name === "discover_robots" && Array.isArray(result.robots)) { setRobots(result.robots); }
      if (tool.name === "connect_robot" && result.robotId && result.connection) {
        setConnected(prev => [...new Set([...prev,result.robotId!])]); setSelected(result.robotId);
        setDiscover(false); setLastSeen(prev => ({...prev,[result.robotId!]:Date.now()}));
      }
      if (tool.name === "disconnect_robot" && result.robotId) {
        setConnected(prev=>prev.filter(id=>id!==result.robotId));
        if (selected===result.robotId) {setSelected(null);setRightOpen(false);}
      }
    }
    void runtime.refresh();
  };
  return {
    activity, studio, studioCommand,
    runtime,
    applyToolResults,
    appendMessages,
    setChatModel,
    setChatTools,
    disconnect,
    endpoint,
    setEndpoint,
    transport,
    robots,
    connected,
    selected,
    setSelected,
    connecting,
    stopped,
    chats,
    removeHistory:(id?:string)=>{
      const blank=chat && (!id || chatId===id) ? {...chat,id:uid(),title:"New conversation",messages:[]} : null;
      setChats(rows=>[...(blank?[blank]:[]),...(id?rows.filter(c=>c.id!==id):[])]);
      if(blank)setChatId(blank.id);
    },
    chatId,
    setChatId,
    draft,
    setDraft,
    error,
    setError,
    notice,
    setNotice,
    discover,
    fromRobots,
    setFromRobots,
    setDiscover,
    leftOpen,
    setLeftOpen,
    selectRobot, robotView, setRobotView, camera, setCamera,
    rightOpen,
    setRightOpen,
    controls,
    setControls,
    search,
    setSearch,
    pending,
    mode,
    active,
    chat,
    isStopped,
    stale,
    ready,
    canControl: ready && !active?.readOnly,
    transmit,
    newChat,
    scan,
    backFromDiscovery,
    connect, cancelConnection,
    request,
    stop,
  };
}

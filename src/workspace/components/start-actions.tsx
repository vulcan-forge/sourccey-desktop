import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Power, Square } from "lucide-react";
import { workspaceFetch } from "../lib/transport";

type Props = { logs: React.ReactNode;
  stopStatus: string;
  robot: string;
  ip?: string;
  fresh: boolean;
  quietGap?: boolean;
  commandsReady?: boolean;
  enabled?: boolean;
  owner?: string | null;
  busy: boolean;
  refresh: () => Promise<void>;
  stop: () => void;
  settings: () => void;
};

export function StartActions({logs, quietGap, stopStatus, robot, ip, fresh, commandsReady=true, enabled, owner, busy, refresh, stop, settings}: Props) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [seconds,setSeconds] = useState(0);
  const [checking,setChecking] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const since = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now()-since)/1000)), 1000);
    return () => window.clearInterval(timer);
  }, [pending]);
  const request = useRef(0);
  const startButton = useRef<HTMLButtonElement>(null);
  const running = fresh && enabled === true;
  const available = fresh && commandsReady && enabled === false && !owner && !busy && !!ip;

  // Navigation from chat and browser can reveal the control, never activate it.
  useEffect(() => {
    const reveal = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.robot === robot && detail.panel === "start") startButton.current?.scrollIntoView({block:"nearest"});
    };
    window.addEventListener("studio-setup", reveal);
    return () => {
      request.current++;
      window.removeEventListener("studio-setup", reveal);
    };
  }, [robot]);

  useEffect(() => {
    if (running) {
      request.current++;
      setPending(false);
      setMessage("");
    }
  }, [running]);

  const submit = async () => {
    if (!available || pending) return;
    // Start disables itself immediately. Keep the keyboard target in Controls.
    startButton.current?.closest<HTMLElement>("#robot-panel")?.focus({preventScroll:true});
    const id = ++request.current;
    setSeconds(0);
    setChecking(false);
    setPending(true);
    setMessage("");
    let failure = "";
    try {
      const response = await workspaceFetch("/api/robots/start", {
        method:"POST", body: JSON.stringify({robot, ip, confirmed:true})
      });
      const result = await response.json();
      if (!response.ok || !result.accepted) failure = result.error || "Start unconfirmed";
    } catch {
      failure = "Start unconfirmed";
    }
    if (id !== request.current) return;
    setChecking(true);
    // A late or lost SSH reply does not mean that the command failed.
    // Reconcile using observations only. Never repeat a motor command.
    for (let attempt = 0; attempt < 3 && id === request.current; attempt++) {
      await refresh().catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 450));
    }
    if (id === request.current) {
      setPending(false);
      setMessage(failure || "Start unconfirmed. Check robot.");
    }
  };

  const progress = checking ? "Checking robot status" : seconds >= 5 ? "Waiting for robot" : "Sending start request";
  const status = stopStatus || (pending && !running ? progress + (seconds ? " · " + seconds + "s" : "") : quietGap ? "Robot observations" : !fresh || !commandsReady ? "Link offline" :
    running ? "Robot observations" : message || "Robot observations");
  return <footer className="robot-panel-footer studio-power">
    <span role="status" aria-live="polite">
      <i className={pending || !fresh || !commandsReady ? "is-starting" : "is-live"}/>
      {pending ? <span aria-label={progress}>{status}</span> : status}
    </span>
    {message && !running && /ssh|password|username|host key/i.test(message) &&
      <button className="robot-subtle" onClick={settings}>SSH settings</button>}
    {logs}
    <button type="button" ref={startButton} data-waiting={quietGap && enabled===false && !owner && !busy && !pending && !!ip} className="studio-start" aria-label="Start robot"
      aria-busy={pending} disabled={!available || pending} onClick={submit}>
      {pending ? <LoaderCircle className="studio-spin" size={15}/> : <Power size={15}/>}{!fresh && !quietGap && !pending ? "Paused" : running || (quietGap && enabled) ? "Started" : pending ? "Starting…" : "Start"}
    </button>
    <button type="button" className="robot-stop" aria-label="Stop robot"
      onClick={() => {request.current++; setPending(false); setMessage(""); stop();}}>
      <Square size={12} fill="currentColor"/>Stop
    </button>
  </footer>;
}

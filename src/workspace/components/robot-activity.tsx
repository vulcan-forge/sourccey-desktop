"use client";
import { useEffect, useId, useRef, useState } from "react";
import {invoke} from "@tauri-apps/api/core";
import { ScrollText } from "lucide-react";

type Entry = { at: number; event: string };
const labels: Record<string, string> = {
  "actions.enabled": "Robot started", "actions.disabled": "Robot stopped",
  "owner.none": "Controls released", "owner.lan": "Local control",
  "owner.cloud": "Web control", "owner.kiosk": "Kiosk control",
  "relay.offline": "Relay offline", "relay.idle": "Relay ready",
  "relay.connected": "Relay connected", "relay.connecting": "Connecting to relay",
  "relay.unauthorized": "Relay authorization needed", "relay.timeout": "Relay timed out",
  "relay.unavailable": "Relay unavailable", "relay.disconnected": "Relay disconnected",
  "control.error": "Control error · check kiosk logs", "control.stopped": "Control session ended",
};

export function useRobotActivity(id: string | null, fresh: boolean, control?: {
  actions_enabled?: boolean; log?: Entry[];
}) {
  const enabled = fresh && typeof control?.actions_enabled === "boolean" ? control.actions_enabled : null;
  const previous = useRef<{id: string; enabled: boolean} | null>(null);
  const [change, setChange] = useState<{id:string; text:string} | null>(null);
  const [stopRequest, setStopRequest] = useState<{id:string; at:number} | null>(null);
  const [late, setLate] = useState(false);
  const [cleared, setCleared] = useState<Map<string,number>>(() => new Map());
  const [recent, setRecent] = useState<{id:string; entries:Entry[]}>();
  useEffect(() => {
    if (previous.current?.id !== id) previous.current = null;
    if (!id || enabled === null || previous.current?.enabled === enabled) return;
    const transition = !!previous.current;
    previous.current = {id, enabled};
    const entry = { at: Date.now(), event: enabled ? "actions.enabled" : "actions.disabled" };
    setRecent(last => ({id, entries: [entry, ...(transition && last?.id === id ? last.entries : [])].slice(0,20)}));
    if (transition) setChange({id, text: enabled ? "Robot started" : "Robot stopped"});
  }, [id, enabled]);
  useEffect(() => {
    if (!change) return;
    const timer = setTimeout(() => setChange(null), 3500);
    return () => clearTimeout(timer);
  }, [change]);
  useEffect(() => {
    if (!stopRequest) return;
    if (stopRequest.id !== id || enabled === false) {
      setStopRequest(null);
      return;
    }
    const timer = setTimeout(() => setLate(true), Math.max(0,stopRequest.at+5000-Date.now()));
    return () => clearTimeout(timer);
  }, [stopRequest, id, enabled]);
  // Show only known lifecycle events, never raw messages or credentials.
  const events = Array.isArray(control?.log) ? control.log.slice(-20).filter(e =>
    e && typeof e.event === "string" && Object.prototype.hasOwnProperty.call(labels,e.event)
    && Number.isSafeInteger(e.at) && e.at > 0 && e.at < 8640000000000000
  ).reverse() : [];
  // Mark the newest visible entry using the source clock. Polls replay the same
  // rolling window and the robot clock can differ from this computer's clock.
  const entries = events.length ? events : recent?.id === id ? recent.entries : [];
  const source = events.length ? "Robot" : "This session";
  const key = source + "/" + id;
  const cutoff = cleared.get(key) ?? 0;
  const visible = entries.filter(e => e.at > cutoff);
  function clear() {
    const latest = Math.max(cutoff, ...visible.map(e => e.at));
    setCleared(last => new Map(last).set(key, latest));
  }
  return {
    toast: change?.id === id ? change?.text : null,
    entries: visible, source, clear,
    fresh,
    stopStatus: stopRequest && stopRequest.id===id && enabled!==false
      ? late ? "Stop not verified · use physical cutoff" : "Stopping…" : "",
    requestStop: () => { if (id) {setLate(false);setStopRequest({id,at:Date.now()});} },
  };
}

type FaultLink={robot:string;ip:string};
function CheckMotorLog({robot,ip}:FaultLink){
  const [reading,setReading]=useState(false);
  const [detail,setDetail]=useState("");
  async function check(){
    setReading(true);
    try{
      const {ok,data}=await invoke<{ok:boolean;data:{summary?:string;error?:string}}>("workspace_request",
        {area:"robots",action:"ssh",body:{op:"motor_log",robot,ip}});
      setDetail((ok?data.summary:data.error)||"No diagnostic available.");
    }catch{setDetail("Motor diagnostics are unavailable.");}
    finally{setReading(false);}
  }
  return <section className="studio-log-heading" style={{display:"grid",gap:6,paddingBlock:6}}>
    <button type="button" disabled={reading} onClick={()=>void check()}>{reading?"Checking…":"Check motor log"}</button>
    <p role="status">{detail||"Read recent host errors using saved SSH."}</p>
  </section>;
}
export function RobotLogs({activity, onOpen,fault}: {activity:ReturnType<typeof useRobotActivity>; onOpen:()=>void;fault?:FaultLink}) {
  const [open,setOpen] = useState(false);
  const panel = useId();
  return <>
    <button className="studio-logs" type="button" aria-label="Robot logs" aria-expanded={open}
      aria-controls={panel} onClick={() => { if (!open) onOpen(); setOpen(!open); }}>
      <ScrollText size={15}/>Logs
    </button>
    {open && <ActivityList activity={activity} panel={panel} fault={fault}/>}
  </>;
}
export function ActivityList({activity,panel,fault}:{activity:ReturnType<typeof useRobotActivity>;panel?:string;fault?:FaultLink}) {
  return <div id={panel} className="studio-log-pane" role="region" aria-label="Recent robot activity" tabIndex={0}>
      <div className="studio-log-heading">
        <strong>{activity.source} · {activity.fresh ? "Recent activity" : "Waiting for live data"}</strong>
        {panel && <button type="button" aria-label="Clear logs" disabled={!activity.entries.length}
          onClick={activity.clear}>Clear</button>}
      </div>
      {fault&&<CheckMotorLog key={fault.robot+fault.ip} {...fault}/>}
      {activity.entries.map(({at,event},i) => <div key={at+"-"+event+"-"+i}>
        <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleTimeString()}</time>{labels[event]}
      </div>)}
      {!activity.entries.length && <div>No events yet</div>}
  </div>;
}

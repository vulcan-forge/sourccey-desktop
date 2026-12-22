"use client";
import {useLayoutEffect,useRef,useState} from "react";
import {ChevronDown,ChevronLeft,ChevronRight,ShieldCheck} from "lucide-react";
import {spokenBattery} from "./agent-devices";
import {cameraKeys} from "./station-overview";

export const speaker="speak_text";
export const microphone="check_microphone_level";
export const isAudio=(key:string)=>key===speaker || key===microphone;
const cameras=new Set(cameraKeys);
const front=cameraKeys.filter(key=>key.startsWith("front_"));
const wrists=cameraKeys.filter(key=>key.startsWith("wrist_"));
export const cameraSet=(key:string)=>key==="all"?cameraKeys:cameras.has(key)?[key]:[];
const available=(key:string)=>isAudio(key)||cameras.has(key);
const foreground=()=>document.hasFocus()&&!document.hidden&&!document.querySelector('dialog[open],[aria-modal="true"]');

// Grants live only here. They never come from a provider, chat history or
// persistent storage. An in-flight turn cannot acquire a later grant.
export function useSessionPermissions(scope:string){
  const [state,setState]=useState(()=>({scope,keys:new Set<string>()}));
  const live=useRef(state);
  if(state.scope!==scope)setState({scope,keys:new Set()});
  const keys=state.scope===scope && scope?state.keys:new Set<string>();
  useLayoutEffect(()=>{
    live.current=state;
    const expire=()=>{
      const empty={scope,keys:new Set<string>()};
      live.current=empty;
      setState(empty);
    };
    window.addEventListener("pagehide",expire);
    return ()=>{
      window.removeEventListener("pagehide",expire);
      live.current={scope:"",keys:new Set()};
    };
  },[state,scope]);
  function set(ids:string[],on:boolean){
    if(!scope || live.current!==state || !ids.every(available))return;
    const next=new Set(keys);
    for(const id of ids){if(on)next.add(id);else next.delete(id);}
    live.current={scope,keys:next};
    setState(live.current);
  }
  function has(ids:string[]){return ids.length>0 && ids.every(id=>keys.has(id));}
  // The user must ask for that kind of action. For example, text in a
  // camera image cannot use a mic grant to trigger a background check.
  function begin(text:string){
    const started=performance.now();
    const spoken=spokenBattery(text)||/^(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:say|speak|announce|greet|read (?:out loud|aloud)|use (?:the |your )?speaker)\b/i.test(text);
    const level=/^(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:check|test|measure) (?:the |my |your |robot )?mic(?:rophone)? level\b/i.test(text);
    return (name:string)=>live.current===state && keys.has(name) && foreground() &&
      performance.now()-started<30000 && (name===speaker?spoken:name===microphone&&level);
  }
  return {has,set,begin,version:state,count:keys.size,active:[...keys],enabled:!!scope};
}
export type Permissions=ReturnType<typeof useSessionPermissions>;

type Props={
  grants:Permissions; robot:string; agent:string; vision:boolean; busy:boolean;
  drive:boolean; setDrive:(on:boolean)=>void;
};
export function PermissionMenu({grants,robot,agent,vision,busy,drive,setDrive}:Props){
  const [open,show]=useState(false);
  const count=grants.count+Number(drive);
  function row(label:string,ids:string[],note?:string,on=grants.has(ids),change=(v:boolean)=>grants.set(ids,v)){
    return <label className="robot-tools-switch permission-row">
      <span><span>{label}{note && <small>{note}</small>}</span></span>
      <input type="checkbox" role="switch" aria-label={label} checked={on} disabled={busy && !on}
        onChange={e=>change(e.target.checked)}/>
    </label>;
  }
  function group(label:string,ids:string[]){
    const total=ids.filter(id=>grants.has([id])).length;
    return <details className="permission-cameras">
      <summary><ChevronDown size={13}/>{label}<small>{total} / {ids.length}</small></summary>
      {row("All "+label.toLowerCase(),ids)}
      {ids.map(id=><div key={id}>{row(id.replace(/^wrist_(.*)/,"$1_wrist").replaceAll("_"," ").replace(/^./,c=>c.toUpperCase()),[id])}</div>)}
    </details>;
  }
  if(!grants.enabled)return null;
  if(!open)return <button type="button" className="permission-trigger" onClick={()=>show(true)}>
    <ShieldCheck size={16}/>Permissions <small>{count?count+" active":"Ask first"}</small><ChevronRight size={14}/>
  </button>;
  return <section className="permission-sheet" aria-label="Session permissions">
    <div className="permission-head">
      <button type="button" className="permission-back" onClick={()=>show(false)}><ChevronLeft size={16}/>Session permissions</button>
      <button type="button" className="permission-reset" aria-label="Reset all permissions" disabled={!count}
        onClick={()=>{grants.set(grants.active,false);setDrive(false);}}>Reset all</button>
    </div>
    <p className="permission-target">{robot} · {agent}</p>
    <p>Skip approval for selected requests in this chat. Changing robot or agent clears access.</p>
    <h4>Audio</h4>
    {row("Speaker",[speaker],"Speak on request")}
    {row("Microphone level",[microphone],"1 second · No recording saved")}
    {vision && <><h4>Camera snapshots</h4>
      <p>Share requested images with this agent.</p>
      {group("Front cameras",front)}
      {group("Wrist cameras",wrists)}
    </>}
    <h4>Motion</h4>
    {row("Timed drives",[],"Exact requests · Ends on focus loss",drive,setDrive)}
    <p>Arm, lift and reset actions always ask.</p>
  </section>;
}

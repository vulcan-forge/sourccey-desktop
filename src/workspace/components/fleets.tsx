"use client";
import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {Network,Plus,X} from "lucide-react";
import type {useRobotWorkspace} from "../hooks/use-robot-workspace";
import {driveFleet,fleetDirections,fleetKey,fleetName,fleetRequest,readFleets,stopFleet,type Fleet,type FleetRequest} from "../lib/fleets";
import {savedVoiceLimit} from "./agent-permissions";
import {robotIdentity} from "./station-overview";
import "./fleets.css";

type Workspace=ReturnType<typeof useRobotWorkspace>;
type VoiceRun={signal:AbortSignal;valid:()=>boolean;limit:number};
const empty:Fleet={name:"",members:[]};
const load=()=>{try{return readFleets(localStorage.getItem(fleetKey));}catch{return [];}};
export function useFleets(w:Workspace,provider:string,model:string){
  const [rows,setRows]=useState<Fleet[]>([]);
  const [editor,edit]=useState<Fleet|null>(null);
  const [review,setReview]=useState<FleetRequest>();
  const [running,setRunning]=useState("");
  const active=useRef<AbortController|null>(null);
  const latest=useRef(w);
  useLayoutEffect(()=>{latest.current=w;});
  useEffect(()=>{
    const sync=()=>{active.current?.abort();setRows(load());};
    const stored=(e:StorageEvent)=>{if(!e.key||e.key===fleetKey)sync();};
    const interrupt=(e:Event)=>{
      if(!active.current)return;
      if(e.type==="keydown"){e.preventDefault();e.stopImmediatePropagation();}
      active.current.abort();
    };
    sync();
    window.addEventListener("storage",stored);
    window.addEventListener("keydown",interrupt,true);
    window.addEventListener("pointerdown",interrupt,true);
    window.addEventListener("pagehide",interrupt);
    return ()=>{
      active.current?.abort();
      window.removeEventListener("storage",stored);
      window.removeEventListener("keydown",interrupt,true);
      window.removeEventListener("pointerdown",interrupt,true);
      window.removeEventListener("pagehide",interrupt);
    };
  },[]);
  useLayoutEffect(()=>()=>active.current?.abort(),[w.selected,w.chatId,provider,model,rows,w.discover]);
  function store(next:Fleet[]){
    try{localStorage.setItem(fleetKey,JSON.stringify(next));setRows(next);return true;}
    catch{return false;}
  }
  function problem(f:Fleet,voice?:VoiceRun,ms=0){
    const state=latest.current;
    if(voice && (!voice.valid() || !f.members.some(m=>m.id===state.selected)))
      return "Start Conversation on a member of this fleet with Voice movement enabled.";
    if(!voice&&(document.hidden||!document.hasFocus()))return "Keep Studio open for manual fleet moves.";
    if(state.studio.follow||state.pending||state.runtime.pending)return "Finish the current operation first.";
    for(const m of f.members){
      const matches=state.robots.filter(r=>r.id===m.id);
      if(!state.connected.includes(m.id)||matches.length!==1||matches[0]?.readOnly||matches[0]?.bridgeId!=="desktop-lan")
        return "Connect "+m.label+" in Studio first.";
      if(voice){
        const limit=m.id===state.selected?voice.limit:savedVoiceLimit(m.id,provider,model);
        if(limit*1000<ms)return "Allow and remember Voice movement for "+m.label+" with the same agent and duration.";
      }
    }
    return "";
  }
  async function execute(req:FleetRequest,voice?:VoiceRun){
    const {fleet,move,action}=req;
    if(action==="status"){
      const n=fleet.members.filter(m=>latest.current.connected.includes(m.id)).length;
      return n+" of "+fleet.members.length+" members of Fleet "+fleet.name+" are connected.";
    }
    if(action==="stop"){active.current?.abort();return stopFleet(fleet);}
    if(!move || active.current)return "Finish the current fleet move first.";
    if(!rows.includes(fleet))return "Reopen Fleets and check the current membership.";
    const snapshot=JSON.stringify(rows);
    const check=()=>snapshot!==JSON.stringify(load())?"Fleets changed. Please ask again.":problem(fleet,voice,move.duration_ms);
    const blocked=check();
    if(blocked)return blocked;
    const ctrl=new AbortController();
    const stop=()=>ctrl.abort();
    active.current=ctrl;
    voice?.signal.addEventListener("abort",stop,{once:true});
    if(!voice)window.addEventListener("blur",stop);
    setRunning(fleet.name);
    try{return await driveFleet(fleet,move,ctrl.signal,check);}
    finally{
      voice?.signal.removeEventListener("abort",stop);
      window.removeEventListener("blur",stop);
      active.current=null;setRunning("");
    }
  }
  const open=(fleet=rows[0]||empty,req?:FleetRequest)=>{setReview(req);edit(fleet);};
  return {rows,open,create:()=>open(empty),execute,parse:(text:string)=>fleetRequest(text,rows),
    panel:editor?<FleetPanel w={w} rows={rows} initial={editor} review={review} running={running}
      close={()=>{active.current?.abort();edit(null);}} store={store} run={execute}/>:null};
}
export type Fleets=ReturnType<typeof useFleets>;

function FleetPanel({w,rows,initial,review,running,close,store,run}:{
  w:Workspace;rows:Fleet[];initial:Fleet;review?:FleetRequest;running:string;close:()=>void;
  store:(rows:Fleet[])=>boolean;run:(req:FleetRequest)=>Promise<string>;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [selected,select]=useState(initial);
  const [name,rename]=useState(initial.name);
  const [members,choose]=useState(initial.members);
  const [message,report]=useState("");
  const [deleting,confirm]=useState(false);
  const commandId=useRef(0);
  const [direction,turn]=useState(review?.move?.direction||"turn_left");
  const [ms,duration]=useState(review?.move?.duration_ms||1000);
  const [queue,connect]=useState<string[]>([]);
  const attempted=useRef("");
  const busy=!!running||!!queue.length;
  const changed=selected.name!==name||selected.members!==members;
  const count=members.filter(m=>w.connected.includes(m.id)).length;
  const options=[...new Map([...members,...w.robots.map(r=>{
    const info=robotIdentity(r);
    return {id:r.id,label:info.name+" · "+(info.ip||r.id)};
  })].map(m=>[m.id,m])).values()];
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    if(!queue.length||w.connecting)return;
    const id=queue.find(member=>!w.connected.includes(member));
    const robot=w.robots.find(r=>r.id===id);
    if(id&&robot&&w.transport==="online"){
      if(attempted.current!==id){
        attempted.current=id;
        w.connect(robot);
        return;
      }
      // The socket may have replied before the connecting render committed.
      // Only a reported error is evidence of failure.
      if(!w.error)return;
    }
    const timer=setTimeout(()=>{
      attempted.current="";
      connect([]);
      report(id?"Could not connect every member. Discover robots and try again.":"All members connected.");
    },0);
    return ()=>clearTimeout(timer);
  },[w,queue]);
  function pick(f:Fleet){
    select(f);rename(f.name);choose(f.members);report("");confirm(false);
  }
  function save(){
    const value=name.trim().replace(/\s+/g," ");
    if(!fleetName.test(value)||value.length>32)return report("Start with a letter and use letters, numbers and spaces.");
    if(rows.some(f=>f!==selected&&f.name.toLowerCase()===value.toLowerCase()))return report("Choose a different fleet name.");
    if(members.length<2)return report("Choose at least two robots.");
    if(members.some(m=>/^lan-\d+-\d+-\d+-\d+$/.test(m.id)))return report("Each member needs a stable robot ID. An IP address alone can change owners.");
    const next={name:value,members};
    if(!store([...rows.filter(f=>f!==selected),next]))return report("Couldn’t save this fleet on this PC.");
    pick(next);report("Fleet saved on this PC.");
  }
  async function command(action:"move"|"stop"){
    const id=++commandId.current;
    report(action==="move"?"Checking every robot…":"Sending stop…");
    const result=await run({fleet:selected,action,move:{direction,duration_ms:ms}});
    if(id===commandId.current)report(result);
  }
  return <dialog ref={dialog} className="fleet-panel" aria-label="Fleets" onCancel={e=>{e.preventDefault();close();}}>
    <header><Network size={20}/><strong>Fleets</strong><button type="button" aria-label="Close fleets" onClick={close}><X size={16}/></button></header>
    <div className="fleet-body">
      <div className="fleet-row">
        <select aria-label="Saved fleets" disabled={busy} value={selected.name} onChange={e=>pick(rows.find(f=>f.name===e.target.value)||empty)}>
          <option value="">New fleet</option>{rows.map(f=><option key={f.name}>{f.name}</option>)}
        </select>
        <button disabled={busy} onClick={()=>pick(empty)}><Plus size={15}/> New fleet</button>
      </div>
      <label>Fleet name<input disabled={busy} value={name} maxLength={32} placeholder="Alpha" onChange={e=>{rename(e.target.value);report("");}}/></label>
      <div className="fleet-row"><strong>Members · {count}/{members.length} connected</strong>
        <button disabled={busy||w.transport==="scanning"} onClick={()=>void w.scan()}>{w.transport==="scanning"?"Discovering…":"Discover"}</button>
      </div>
      <section className="fleet-members" aria-label="Fleet members">
        {!options.length&&<p>Discover robots on your network to get started.</p>}
        {options.map(m=><label key={m.id}><input type="checkbox" disabled={busy} checked={members.some(x=>x.id===m.id)}
          onChange={e=>{choose(e.target.checked?[...members,m]:members.filter(x=>x.id!==m.id));report("");}}/>
          <span>{m.label}</span><small>{w.connected.includes(m.id)?"Connected":w.robots.some(r=>r.id===m.id)?"Available":"Offline"}</small></label>)}
      </section>
      <div className="fleet-row">
        <button className="primary" disabled={busy||!changed} onClick={save}>Save fleet</button>
        {selected.name&&<button disabled={busy} onClick={()=>{
          if(!deleting){confirm(true);return;}
          const next=rows.filter(f=>f!==selected);
          if(store(next))pick(next[0]||empty);else report("Couldn’t remove this fleet.");
        }}>{deleting?"Confirm deletion":"Delete fleet"}</button>}
        {!!selected.name&&!changed&&count<members.length&&<button disabled={busy} onClick={()=>{report("Connecting…");connect(members.map(m=>m.id));}}>Connect fleet</button>}
      </div>
      {selected.name&&!changed&&<section className="fleet-command" aria-label="Fleet command">
        <strong>Move all {members.length} robots · 30% speed</strong>
        <div className="fleet-row">
          <select aria-label="Fleet direction" value={direction} disabled={busy} onChange={e=>turn(e.target.value)}>
            {fleetDirections.map(d=><option value={d} key={d}>{d.replace("_"," ")}</option>)}
          </select>
          <label>Seconds<input type="number" min=".1" max="5" step=".1" value={ms/1000} disabled={busy} onChange={e=>duration(Math.round(Number(e.target.value)*1000))}/></label>
        </div>
        <p>Check spacing and paths. Each robot moves relative to its own heading. Start times can differ. Press any key in Studio to interrupt.</p>
        <div className="fleet-row">
          <button className="primary" disabled={busy||count!==members.length||ms<100||ms>5000} onClick={()=>void command("move")}>{running?"Moving…":"Move fleet"}</button>
          <button className="halt" onClick={()=>void command("stop")}>Stop fleet</button>
        </div>
        <p>Say “Fleet {selected.name}, turn left for one second” in Conversation on a member. Enable and remember Voice movement for each robot with the same agent. The microphone pauses during movement.</p>
      </section>}
      <output aria-live="polite">{message||w.error}</output>
    </div>
  </dialog>;
}

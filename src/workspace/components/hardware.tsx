"use client";
import {invoke} from "@tauri-apps/api/core";
import {useEffect,useState} from "react";
import "./hardware.css";
import {Cpu,MemoryStick,Monitor,X,AudioLines,BrainCircuit} from "lucide-react";

type Specs={cpu:string;cpuLoad?:number;ram:number;free:number;gpus:string[];memory:{name:string;used:number;total:number;load:number}[]};
function Meter({value}:{value:number}){
  return <div className="sys-meter" aria-hidden="true"><i style={{width:Math.min(100,Math.max(0,value))+"%"}}/></div>;
}
export function Hardware({agent}:{agent:string}){
  const [open,show]=useState(false);
  const [spec,set]=useState<Specs>();
  const [installed,model]=useState<boolean>();
  const [error,fail]=useState("");
  useEffect(()=>{
    if(!open)return;
    const close=(e:KeyboardEvent)=>{
      if(e.key!=="Escape")return;
      e.preventDefault();e.stopPropagation();
      document.getElementById("sys-card")?.hidePopover();
    };
    window.addEventListener("keydown",close,true);
    let cancelled=false;
    let timer:number;
    async function read(){
      try{
        const [s,w]=await Promise.all([invoke<Specs>("studio_hardware"),invoke<{installed:boolean}>("whisper_package",{action:"status"})]);
        if(cancelled)return;
        set(s);model(w.installed);fail("");
      }catch{if(!cancelled)fail("Windows hardware information unavailable.");}
      if(!cancelled)timer=window.setTimeout(read,5000);
    }
    void read();
    return ()=>{cancelled=true;clearTimeout(timer);window.removeEventListener("keydown",close,true);};
  },[open]);
  const usage=spec?Math.max(0,spec.ram-spec.free):0;
  return <>
    <button type="button" popoverTarget="sys-card" aria-label="GPU & System">
      <Cpu size={18}/><span>GPU &amp; System</span>
    </button>
    <section id="sys-card" aria-label="System performance" popover="auto" onToggle={e=>show(e.newState==="open")}>
      <header><strong>System performance</strong>
        <button type="button" aria-label="Close performance" popoverTarget="sys-card" popoverTargetAction="hide"><X size={16}/></button>
      </header>
      {error?<p role="status">{error}</p>:!spec?<p role="status">Reading this computer…</p>:<>
        {spec.memory.map((g,i)=><article key={i}>
          <h3><Monitor/>GPU <em>{g.load}%</em></h3>
          <p>{g.name}</p>
          <Meter value={g.load}/>
          {g.total>0&&<><h3>Video memory <em>{(g.used/1024).toFixed(1)} / {(g.total/1024).toFixed(1)} GB</em></h3>
          <Meter value={g.used*100/g.total}/></>}
        </article>)}
        {(!spec.memory.length || spec.gpus.some(name=>!spec.memory.some(g=>g.name===name)))&&
          <article><h3><Monitor/>Graphics</h3>
            <p>{spec.gpus.filter(name=>!spec.memory.some(g=>g.name===name)).join(" · ")||"No adapter reported"}</p>
            <small>Usage unavailable for this adapter</small>
          </article>}
        <article><h3><MemoryStick/>System RAM <em>{usage.toFixed(1)} / {spec.ram} GB</em></h3>
          {spec.ram>0&&<Meter value={usage*100/spec.ram}/>}
          <p>{spec.free} GB available</p>
        </article>
        <article><h3><Cpu/>CPU {typeof spec.cpuLoad==="number"&&<em>{spec.cpuLoad}%</em>}</h3>
          {typeof spec.cpuLoad==="number"&&<Meter value={spec.cpuLoad}/>}
          <p>{spec.cpu}</p>
        </article>
      </>}
      <footer>
        <h3><BrainCircuit/>Agent</h3><p>{agent||"No agent selected"}</p>
        <h3><AudioLines/>Transcription</h3><p>Whisper Base · {installed===false?"Not installed":installed?"Local CPU":"Checking…"}</p>
        <small>System usage across all apps · Refreshes every 5 s</small>
      </footer>
    </section>
  </>;
}

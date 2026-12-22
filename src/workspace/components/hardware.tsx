"use client";
import {invoke} from "@tauri-apps/api/core";
import {useEffect,useState} from "react";
import {Cpu} from "lucide-react";

type Specs={cpu:string;ram:number;free:number;gpus:string[];memory:{name:string;used:number;total:number;load:number}[]};
export function Hardware({agent}:{agent:string}){
  const [open,show]=useState(false);
  const [spec,set]=useState<Specs>();
  const [installed,model]=useState<boolean>();
  const [error,fail]=useState("");
  useEffect(()=>{
    if(!open)return;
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
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[open]);
  return <details className="voice-hardware" onToggle={e=>show(e.currentTarget.open)}>
    <summary><Cpu size={16}/> Hardware & models</summary>
    <div><b>Agent selected</b>{agent||"No agent selected"}</div>
    <div><b>Transcription</b>Whisper Base English · {installed===false?"Not installed":"CPU only"}</div>
    <small>Whisper runs locally without a GPU. The selected agent manages its own compute.</small>
    {error?<small role="status">{error}</small>:!spec?<small>Checking hardware…</small>:<>
      <div><b>CPU</b>{spec.cpu||"Unavailable"}</div>
      <div><b>System RAM</b>{spec.free} GB free of {spec.ram} GB</div>
      <div><b>Graphics</b>{spec.gpus.join(" · ")||"No adapter reported"}</div>
      {spec.memory.map((m,i)=><div key={i}><b>{m.name}</b>{m.load}% GPU · {m.used} / {m.total} MiB VRAM</div>)}
      {!spec.memory.length&&<small>Live GPU usage unavailable. This does not prevent dictation.</small>}
    </>}
  </details>;
}

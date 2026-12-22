"use client";

import {invoke, isTauri} from "@tauri-apps/api/core";
import {AudioLines, ChevronDown, Check, Download, Mic, Square, X} from "lucide-react";
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from "react";
import "./voice-input.css";
import {Hardware} from "./hardware";

type Status = {installed:boolean; supported:boolean; installing:boolean; bytes:number; total:number};
const whisper = <T,>(action:string)=>invoke<T>("whisper_package",{action});
type Stage = "connecting" | "listening" | "finishing" | "transcribing" | "thinking" | "speaking";
const labels = {thinking:"Thinking…",speaking:"Speaking…",connecting:"Connecting microphone…",listening:"Listening",finishing:"Finishing…",transcribing:"Transcribing locally…"};
const voice = <T,>(action:string,id:string,extra?:object)=>invoke<T>("voice_input",{action,body:{id,...extra}});

// Both entry points use one native package and installation lock.
export function VoicePackage({record,connected,onChange,children}:{
  children?:React.ReactNode;
  record?:()=>void; connected?:boolean; onChange?:()=>Promise<void>;
}){
  const [status,setStatus]=useState<Status>();
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const [test,setTest]=useState("");
  const [licenses,setLicenses]=useState<string[]>([]);
  const [remove,setRemove]=useState(false);
  const refresh=useCallback(async()=>{
    try {setStatus(await whisper<Status>("status"));}
    catch(e){setError(String(e));}
  },[]);
  const installing=busy==="install"||status?.installing;
  useEffect(()=>{
    if(!isTauri())return;
    const first=setTimeout(()=>void refresh(),0);
    const timer=installing?setInterval(()=>void refresh(),400):undefined;
    return ()=>{clearTimeout(first);clearInterval(timer);};
  },[refresh,installing]);
  async function run(action:string){
    setError(""); setTest(""); setBusy(action); setRemove(false);
    try{
      const result=await whisper<string>(action);
      if(action==="test")setTest(result);
      else await onChange?.();
    }catch(e){setError(String(e));}
    finally{await refresh();setBusy("");}
  }
  return <div className="voice-package">
    {!isTauri()?<small>Available on Windows Desktop</small>:!status ? !error && <small>Checking package…</small>:
      !status.supported?<small>Requires Windows x64</small>:installing?
      <div className="voice-progress">
        <span role="status">{status.bytes===status.total?"Verifying…":"Installing · "+Math.floor(status.bytes/status.total*100)+"%"}</span>
        <button type="button" onClick={()=>void whisper("cancel").catch(e=>setError(String(e)))}>Cancel</button>
        <progress aria-label="Whisper download" max={status.total} value={status.bytes}/>
      </div>:!status.installed?<>
        {record && <small>English dictation on this computer. No GPU required.</small>}
        <button type="button" className="voice-primary" disabled={!!busy} onClick={()=>void run("install")}><Download size={14}/> Install Whisper Base · 150 MB</button>
      </>:<>
        {record && <small>{connected?"Uses the robot mic for up to 20 seconds. Review your draft before sending.":"Connect a robot to dictate."}</small>}
        <div className="voice-actions">
          {record?<button type="button" className="voice-primary" disabled={!connected||!!busy} onClick={record}><Mic size={14}/>Record</button>:
            <span className="voice-ready"><Check size={14}/>Installed</span>}
          <button type="button" title="Transcribe an included sample without opening the mic" disabled={!!busy} onClick={()=>void run("test")}>{busy==="test"?"Testing…":"Test sample"}</button>
          {!record && !remove && <button type="button" disabled={!!busy} onClick={()=>setRemove(true)}>Remove</button>}
          {remove && <><button type="button" onClick={()=>void run("remove")}>Confirm removal</button>
            <button type="button" onClick={()=>setRemove(false)}>Keep</button></>}
        </div>
        {children}
        {test && <small role="status">Sample · {test}</small>}
      </>}
    {error && <small role="alert">{error}</small>}
    {!record && isTauri() && <details onToggle={e=>{if(e.currentTarget.open&&!licenses.length)void whisper<string[]>("licenses").then(setLicenses).catch(e=>setError(String(e)));}}>
      <summary>Whisper.cpp and Whisper licenses</summary>{licenses.map(s=><pre key={s}>{s}</pre>)}
    </details>}
  </div>;
}

type Turn=(text:string,alive:()=>boolean,speaking:()=>void)=>Promise<boolean>;
type Options={robot:string;name:string;epoch:unknown;scope:string;draft:string;setDraft:(text:string)=>void;disabled:boolean;agent:string;turn:Turn;abort:()=>void};
export function useVoiceInput({robot,name,epoch,scope,draft,setDraft,disabled,agent,turn,abort}:Options){
  const [open,setOpen]=useState(false);
  const [stage,setStage]=useState<Stage>();
  const [hands,setHands]=useState(false);
  const [levels,plot]=useState<number[]>([]);
  const [error,setError]=useState("");
  const session=useRef("");
  const request=useRef("");
  const pending=useRef(false);
  const mic=useRef<HTMLButtonElement>(null);
  const panel=useRef<HTMLElement>(null);
  const current=useRef({turn,abort});
  useLayoutEffect(()=>{current.current={turn,abort};});
  const cancel=useCallback(()=>{
    session.current="";
    if(request.current)void voice("cancel",request.current).catch(()=>{});
    if(pending.current)current.current.abort();
    pending.current=false;
    request.current="";
    setStage(undefined);setHands(false);setOpen(false);setError("");
  },[]);
  useLayoutEffect(()=>()=>cancel(),[scope,cancel]);
  // The command fence changes on a short sensor gap. Abort any in-flight
  // audio or provider turn, but don't dismiss an idle settings popover.
  useLayoutEffect(()=>()=>{if(session.current)cancel();},[epoch,cancel]);
  useEffect(()=>{
    if(!open)return;
    function outside(e:PointerEvent){
      if(!session.current&&!panel.current?.contains(e.target as Node)&&!(e.target as Element).closest(".voice-buttons"))cancel();
    }
    function escape(e:KeyboardEvent){if(e.key==="Escape")cancel();}
    function hide(){if(document.hidden)cancel();}
    window.addEventListener("blur",cancel);
    window.addEventListener("pagehide",cancel);
    window.addEventListener("keydown",escape);
    document.addEventListener("pointerdown",outside);
    document.addEventListener("visibilitychange",hide);
    return ()=>{
      window.removeEventListener("blur",cancel);window.removeEventListener("pagehide",cancel);
      window.removeEventListener("keydown",escape);document.removeEventListener("pointerdown",outside);
      document.removeEventListener("visibilitychange",hide);
    };
  },[open,cancel]);
  async function start(auto:boolean){
    if(disabled||session.current||!document.hasFocus()||document.hidden)return;
    const key=crypto.randomUUID();
    session.current=key;setOpen(true);setError("");setHands(auto);plot([]);
    const alive=()=>session.current===key&&document.hasFocus()&&!document.hidden&&!document.querySelector('dialog[open],[aria-modal="true"]');
    const clock=setInterval(async()=>{
      if(session.current!==key)return;
      if(!alive()||!panel.current){cancel();return;}
      const id=request.current;
      if(!id)return;
      try{
        const state=await voice<{stage:Stage;finish:boolean;db:number}>("pulse",id);
        if(request.current!==id||!alive())return;
        if(state.stage==="listening")plot(prev=>[...prev.slice(-39),Math.max(0,Math.min(1,((state.db??-90)+65)/55))]);
        setStage(state.finish&&state.stage!=="transcribing"?"finishing":state.stage);
      }catch{/* Start owns terminal errors. */}
    },120);
    try{
      const pkg=await whisper<Status>("status");
      if(!alive()||!pkg.installed||!robot||!epoch)return;
      do{
        plot([]);setStage("connecting");
        const id=crypto.randomUUID();
        request.current=id;
        const {text}=await voice<{text:string}>("start",id,{robot,epoch,confirmed:true,conversation:auto});
        if(!alive())return;
        request.current="";
        if(!auto){
          const next=draft+(draft&&!/\s$/.test(draft)?" ":"")+text;
          if(next.length>4000)throw Error("Draft too long. Shorten it and dictate again.");
          setDraft(next);setOpen(false);
          requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus());
          return;
        }
        if(/^(?:stop listening|end conversation|stop conversation)[.!?]*$/i.test(text.trim())){cancel();return;}
        setStage("thinking");pending.current=true;
        const again=await current.current.turn(text,alive,()=>{pending.current=false;setStage("speaking");});
        if(!alive())return;
        pending.current=false;
        if(!again){setOpen(false);return;}
        await new Promise(resolve=>setTimeout(resolve,550));
      }while(auto&&alive());
    }catch(e){if(alive())setError(String(e instanceof Error?e.message:e));}
    finally{
      clearInterval(clock);
      if(session.current===key){session.current="";request.current="";pending.current=false;setStage(undefined);setHands(false);}
    }
  }
  function finish(){
    if(!request.current||stage!=="listening")return;
    setStage("finishing");
    void voice("finish",request.current).catch(()=>{});
  }
  const connected=!!robot&&!!epoch;
  return {busy:!!stage,
    button:<div className="voice-buttons">
      <button ref={mic} type="button" className="voice-mic" data-live={!!stage}
        title={hands?"End conversation":stage?"Finish dictation":"Dictate with the robot microphone"}
        aria-label={hands?"End conversation":stage?"Finish dictation":"Robot microphone"}
        disabled={!stage&&disabled||!!stage&&!hands&&stage!=="listening"}
        onClick={()=>hands?cancel():stage?finish():void start(false)}>
        {stage?<Square size={14} fill="currentColor"/>:<Mic size={17}/>}
      </button>
      {!stage&&<button type="button" aria-label="Voice options" className="voice-options" title="Conversation and hardware" disabled={disabled}
        onClick={()=>open?cancel():setOpen(true)}><ChevronDown size={13}/></button>}
    </div>,
    panel:open&&<section ref={panel} className="voice-panel" aria-label="Voice input">
      <div className="voice-title"><AudioLines size={17}/><strong>{hands?"Conversation · "+name:stage?name+" microphone":"Whisper Base"}</strong>
        <button type="button" aria-label={stage?"Cancel dictation":"Close voice input"} onClick={cancel}><X size={15}/></button>
      </div>
      {stage?<><div className="voice-graph" aria-label="Robot microphone level" role="img">
        {Array.from({length:40},(_,i)=><i key={i} style={{height:3+Math.round((stage==="listening"?levels[levels.length-40+i]||0:0)*36)}}/>)}
      </div><div className="voice-actions">
        <span role="status">{labels[stage]}</span>
        {hands?<button type="button" onClick={cancel}>Stop conversation</button>:
          stage==="listening"&&<button type="button" className="voice-primary" onClick={finish}>Done</button>}
      </div><small>Whisper Base · CPU · {hands?"Auto-send to "+agent:"Draft only · 20 s max"}</small></>:
        <><VoicePackage connected={connected&&!disabled} record={()=>void start(false)}>
        {agent&&connected&&<div className="talk-opt"><small>{draft?"Clear your draft to start a conversation.":"Nearby speech goes to "+agent+". Replies play aloud. Actions require manual review."}</small>
          <button type="button" disabled={disabled||!!draft} onClick={()=>void start(true)}>Start conversation</button></div>}</VoicePackage></>}
      {error&&<small role="alert">{error}</small>}
      <Hardware agent={agent}/>
    </section>};
}

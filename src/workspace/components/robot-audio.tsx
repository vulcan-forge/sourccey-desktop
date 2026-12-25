"use client";
import {invoke} from "@tauri-apps/api/core";
import {useEffect,useRef,useState} from "react";
import {workspaceFetch} from "../lib/transport";
import {SpeechPanel} from "./speech-panel";

const voice=<T,>(action:string,id:string,extra?:object)=>
  invoke<T>("voice_input",{action,body:{id,...extra}});
const reason=(e:unknown)=>e instanceof Error?e.message:String(e);

export function RobotAudio({robot,epoch,ready}:{robot:string;epoch:unknown;ready:boolean}){
  const [message,setMessage]=useState("");
  const [transcript,setTranscript]=useState("");
  const [phase,setPhase]=useState("");
  const active=useRef("");
  const busy=!!phase;
  function cancel(){
    const id=active.current;
    active.current="";
    if(id) void voice("cancel",id).catch(()=>{});
  }
  useEffect(()=>{
    const hide=()=>{if(document.hidden && active.current){cancel();setPhase("");setMessage("Listening canceled.")}};
    document.addEventListener("visibilitychange",hide);
    return ()=>{document.removeEventListener("visibilitychange",hide);cancel()};
  },[]);
  async function speak(text:string){
    setPhase("Speaking…");setMessage("");
    try{
      const response=await workspaceFetch("/api/robots/audio",{method:"POST",
        headers:{"Content-Type":"application/json","x-vulcan-request":"1"},
        body:JSON.stringify({robot,epoch,name:"speak_text",text,confirmed:true})});
      const result=await response.json();
      if(!response.ok || result.status!=="completed")throw Error(result.error||"Playback was not confirmed.");
      setMessage("Playback complete.");
    }catch(e){setMessage(reason(e))}finally{setPhase("")}
  }
  async function listen(){
    if(active.current||busy||!ready)return;
    const id=crypto.randomUUID();
    active.current=id;
    setPhase("Connecting to microphone…");setMessage("");
    let timer=0;
    try{
      const pkg=await invoke<{installed:boolean}>("whisper_package",{action:"status"});
      if(active.current!==id)return;
      if(!pkg.installed)throw Error("Install Whisper Base in Packages first.");
      timer=window.setInterval(async()=>{
        if(active.current!==id)return;
        try{
          const state=await voice<{stage:string;finish:boolean}>("pulse",id);
          if(active.current===id)setPhase(state.stage==="transcribing"?"Transcribing…":
            state.finish?"Finishing…":state.stage==="listening"?"Listening…":"Connecting to microphone…");
        }catch{/* The start request reports the final outcome. */}
      },200);
      const result=await voice<{text:string}>("start",id,{robot,epoch,confirmed:true,conversation:false});
      if(active.current===id && result.text.trim()){
        setTranscript(prev=>[prev,result.text.trim()].filter(Boolean).join("\n"));
        setMessage("Transcript ready.");
      }
    }catch(e){if(active.current===id)setMessage(reason(e))}
    finally{clearInterval(timer);if(active.current===id){active.current="";setPhase("")}}
  }
  return <SpeechPanel busy={busy} canSpeak={ready} speak={speak} transcript={transcript}
    clear={()=>setTranscript("")} message={phase||message}
    microphone={<>
      <div>
        {!phase || phase==="Speaking…" ?
          <button type="button" disabled={!ready||busy} onClick={listen}>Listen</button> :
          <><button type="button" onClick={()=>{cancel();setPhase("");setMessage("Canceled.")}}>Cancel</button>
          <button type="button" disabled={phase!=="Listening…"}
            onClick={()=>void voice("finish",active.current).catch(e=>setMessage(reason(e)))}>Done</button></>}
      </div>
      <small>Enable the speaker and microphone in the robot’s Audio settings. Listen for up to 20 seconds, then select Done.</small>
    </>}/>;
}

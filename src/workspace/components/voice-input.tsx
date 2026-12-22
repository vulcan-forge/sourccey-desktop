"use client";

import {invoke, isTauri} from "@tauri-apps/api/core";
import {AudioLines, ChevronDown, Check, Download, Mic, Square, X} from "lucide-react";
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from "react";
import "./voice-input.css";
import {cameraLabel,capture,spokenCamera,type Snapshot} from "./agent-vision";
import {cameraSet,type Permissions} from "./agent-permissions";
import type {useAgentTools} from "./agent-tools";
import {parseArm,voiceArmsKey,liftReply,liftQuestion,unspecifiedLift} from "../lib/voice-arms";
import type {VoicePlan,VoiceArmPlan} from "./agent-trip";
import type {Fleets} from "./fleets";
import {runPersonSearch} from "./voice-search";
import {agentDriveCandidate,personSearch,driveAttempt,needsTurnDirection,turnReply} from "../lib/voice-drive";
import {controlQuestion,voiceIntent} from "../lib/voice-intent";


type Status = {installed:boolean; supported:boolean; installing:boolean; bytes:number; total:number};
const whisper = <T,>(action:string)=>invoke<T>("whisper_package",{action});
type MotionPlan=VoicePlan|VoiceArmPlan;
type Stage = "fleet" | "searching" | "armMoving" | "driveReview" | "driving" | "waiting" | "permission" | "camera" | "locked" | "preview" | "connecting" | "listening" | "finishing" | "transcribing" | "thinking" | "speaking";
const labels = {fleet:"Fleet command",searching:"Looking for a person",armMoving:"Moving arms",driveReview:"Movement",driving:"Driving",waiting:"Waiting for robot…",permission:"Camera access",camera:"Getting snapshot…",locked:"Paused while locked",preview:"Sending automatically…",thinking:"Thinking…",speaking:"Speaking…",connecting:"Connecting microphone…",listening:"Listening",finishing:"Finishing…",transcribing:"Transcribing locally…"};
const voice = <T,>(action:string,id:string,extra?:object)=>invoke<T>("voice_input",{action,body:{id,...extra}});

// Both entry points use one native package and installation lock.
export function VoicePackage({record,connected,onChange,conversation}:{
  conversation?:boolean;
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
        {record && <small>{connected?conversation?"Nearby speech is sent automatically. Replies play aloud.":"Uses the robot mic for up to 20 seconds. Review your draft before sending.":"Connect a robot to dictate."}</small>}
        <div className="voice-actions">
          {record?<button type="button" className="voice-primary" disabled={!connected||!!busy} onClick={record}><Mic size={14}/>{conversation?"Start conversation":"Record"}</button>:
            <span className="voice-ready"><Check size={14}/>Installed</span>}
          <button type="button" title="Transcribe an included sample without opening the mic" disabled={!!busy} onClick={()=>void run("test")}>{busy==="test"?"Testing…":"Test sample"}</button>
          {!record && !remove && <button type="button" disabled={!!busy} onClick={()=>setRemove(true)}>Remove</button>}
          {remove && <><button type="button" onClick={()=>void run("remove")}>Confirm removal</button>
            <button type="button" onClick={()=>setRemove(false)}>Keep</button></>}
        </div>
        {test && <small role="status">Sample · {test}</small>}
      </>}
    {error && <small role="alert">{error}</small>}
    {!record && isTauri() && <details onToggle={e=>{if(e.currentTarget.open&&!licenses.length)void whisper<string[]>("licenses").then(setLicenses).catch(e=>setError(String(e)));}}>
      <summary>Whisper.cpp and Whisper licenses</summary>{licenses.map(s=><pre key={s}>{s}</pre>)}
    </details>}
  </div>;
}

function Waveform({levels}:{levels:number[]}){
  return <div className="voice-graph" aria-label="Robot microphone level" role="img">
    {Array.from({length:40},(_,i)=><i key={i} style={{height:3+Math.round((levels[levels.length-40+i]||0)*29)}}/>)}
  </div>;
}

type Play=(text:string,id:string)=>Promise<void>;
type Turn=(text:string,alive:()=>boolean,speaking:Play,image?:Snapshot)=>Promise<boolean>;
type Options={fleets:Fleets;saveShort:(()=>void)|undefined;classify:(text:string)=>Promise<string>;motion:ReturnType<typeof useAgentTools>["motion"];cameras:Permissions;vision:boolean;refresh:()=>Promise<void>;robot:string;name:string;epoch:unknown;transport:unknown;ready:boolean;speak:Play;scope:string;draft:string;setDraft:(text:string)=>void;disabled:boolean;agent:string;turn:Turn;abort:()=>void};
export function useVoiceInput({fleets,saveShort,classify,motion,cameras,vision,refresh,robot,name,epoch,transport,ready,speak,scope,draft,setDraft,disabled,agent,turn,abort}:Options){
  const [open,setOpen]=useState(false);
  const [menu,setMenu]=useState(false);
  const [conversation,choose]=useState(false);
  const [stage,setStage]=useState<Stage>();
  const [hands,setHands]=useState(false);
  const [levels,plot]=useState<number[]>([]);
  const [error,setError]=useState("");
  const session=useRef("");
  const request=useRef("");
  const pending=useRef(false);
  const background=useRef(false);
  // Render recognized speech in the composer without changing the saved
  // draft or invoking the keyboard's privileged robot command router.
  const [transcript,showTranscript]=useState("");
  const queued=useRef<((send:boolean)=>void)|null>(null);
  const submit=useCallback(()=>queued.current?.(true),[]);
  const [permission,ask]=useState<{view:string;text:string}|null>(null);
  const decision=useRef<((answer:"once"|"session"|"skip",remember?:boolean)=>void)|null>(null);
  const [driveReview,showDrive]=useState<MotionPlan|null>(null);
  const [safety,setSafety]=useState("");
  const interrupted=useRef("");
  const recordingGeneration=useRef<number|null>(null);
  const [inFocus,setInFocus]=useState(true);
  const mic=useRef<HTMLButtonElement>(null);
  const panel=useRef<HTMLElement>(null);
  const current=useRef({fleets,saveShort,classify,motion,turn,abort,speak,epoch,ready,refresh,cameras,transport});
  useLayoutEffect(()=>{current.current={fleets,saveShort,classify,motion,turn,abort,speak,epoch,ready,refresh,cameras,transport};});
  const [motionLabel,setMotionLabel]=useState("");
  const motionAbort=useRef<AbortController|null>(null);
  useLayoutEffect(()=>()=>motionAbort.current?.abort(),[cameras.version,transport,epoch,motion.seconds]);
  const cancel=useCallback(()=>{
    motionAbort.current?.abort();
    if(background.current)current.current.motion.end();
    setSafety("");
    session.current="";background.current=false;
    queued.current?.(false);
    decision.current?.("skip");
    if(request.current)void voice("cancel",request.current).catch(()=>{});
    if(pending.current)current.current.abort();
    pending.current=false;
    request.current="";
    setStage(undefined);setHands(false);setOpen(false);setMenu(false);setError("");
  },[]);
  useEffect(()=>{
    if(!transcript)return;
    const send=queued.current;
    let active=true;
    void voice("wait",session.current,{ms:1200}).then(()=>{
      if(active && queued.current===send)submit();
    }).catch(()=>{if(active)cancel();});
    return ()=>{active=false;};
  },[transcript,submit,cancel]);
  useLayoutEffect(()=>()=>cancel(),[scope,cancel]);
  // A transport reset retires the recording, not the conversation. Robot,
  // account, connection, chat and model changes still end the entire session.
  useLayoutEffect(()=>()=>{
    if(!session.current)return;
    if(!background.current){cancel();return;}
    current.current.motion.stop("Connection changed");
    decision.current?.("skip");
    queued.current?.(false);
    if(request.current){
      interrupted.current=request.current;
      void voice("cancel",request.current).catch(()=>{});
    }
  },[transport,cancel]);
  const active=!!stage;
  useEffect(()=>{
    if(ready||!active||hands)return;
    const timer=setTimeout(()=>{
      if(!session.current||current.current.ready)return;
      cancel();setError("Connection lost. Start the microphone again.");setOpen(true);
    },2500);
    return ()=>clearTimeout(timer);
  },[ready,active,hands,cancel]);
  useEffect(()=>{
    if(!open&&!menu)return;
    function interruptMotion(e:Event){
      if(!motionAbort.current)return;
      if(e.type==="keydown"){e.preventDefault();e.stopImmediatePropagation();}
      motionAbort.current.abort();
    }
    function outside(e:PointerEvent){
      if(!session.current&&!panel.current?.contains(e.target as Node)&&!(e.target as Element).closest(".voice-buttons"))cancel();
    }
    function escape(e:KeyboardEvent){
      if(e.key!=="Escape" || document.querySelector(".tools-menu,dialog[open]"))return;
      e.preventDefault();e.stopPropagation();
      if(decision.current)decision.current("skip");
      else cancel();
    }
    function blur(){
      setInFocus(false);
      if(!background.current)cancel();
    }
    function focus(){
      if(document.hidden||!document.hasFocus())return;
      setInFocus(true);
      // Retire only recordings that lost authorization on the window change.
      const id=request.current;
      const motion=current.current.motion;
      if(background.current && id && interrupted.current!==id && (motion.seconds||current.current.cameras.has([voiceArmsKey])) &&
         (recordingGeneration.current===null || recordingGeneration.current!==motion.capture().generation)){
        interrupted.current=id;
        setStage("connecting");
        void voice("cancel",id).catch(()=>{});
      }
    }
    function hide(){if(document.hidden)blur();else focus();}
    window.addEventListener("focus",focus);
    window.addEventListener("blur",blur);
    window.addEventListener("pagehide",cancel);
    window.addEventListener("keydown",interruptMotion,true);
    window.addEventListener("pointerdown",interruptMotion,true);
    window.addEventListener("keydown",escape,true);
    document.addEventListener("pointerdown",outside);
    document.addEventListener("visibilitychange",hide);
    return ()=>{
      window.removeEventListener("focus",focus);
      window.removeEventListener("blur",blur);window.removeEventListener("pagehide",cancel);
      window.removeEventListener("keydown",interruptMotion,true);
      window.removeEventListener("pointerdown",interruptMotion,true);
      window.removeEventListener("keydown",escape,true);document.removeEventListener("pointerdown",outside);
      document.removeEventListener("visibilitychange",hide);
    };
  },[open,menu,cancel]);
  async function start(auto:boolean){
    if(disabled||session.current||!document.hasFocus()||document.hidden)return;
    setInFocus(true);
    const key=crypto.randomUUID();
    session.current=key;background.current=auto;setMenu(false);setOpen(true);setError("");setHands(auto);plot([]);
    const alive=()=>session.current===key && (auto ||
      (document.hasFocus()&&!document.hidden&&!document.querySelector('dialog[open],[aria-modal="true"]')));
    const wait=(ms:number)=>voice("wait",key,{ms});
    const unlocked=async()=> (await voice<{unlocked:boolean}>("session",key)).unlocked;
    async function waitForUnlock(){
      if(!auto)return;
      while(alive() && !(await unlocked())){
        if(!alive())return;
        setStage("locked");
        await wait(1000);
      }
    }
    async function requireLive(){
      const started=performance.now();
      while(alive()){
        await waitForUnlock();
        if(!alive())return;
        if(current.current.ready && current.current.epoch)return;
        if(!auto && performance.now()-started>=2500)throw Error("Waiting for the robot. Try again.");
        if(auto && performance.now()-started>=1000)setStage("waiting");
        await wait(auto?250:80);
      }
    }
    // Only the very next successful listening turn can supply a missing side.
    let awaitingSide:(()=>boolean)|null=null;
    type PendingLift={units:number;valid:()=>boolean};
    let awaitingArm:PendingLift|null=null;
    let moving=false;
    let waitingMove:MotionPlan|null=null;
    async function feedback(message:string,warning=true){
      if(!alive())return;
      const api=current.current.motion;
      api.report(message);
      setSafety(warning?message:"");
      if(!current.current.ready||!(await unlocked())||!alive())return;
      setStage("speaking");
      try{await api.speak(message);}
      catch{if(alive())setError("Could not play the spoken update.");return false;}
      if(alive())await wait(450);
      return true;
    }
    async function drive(text:string,plan:MotionPlan|string|null){
      const api=current.current.motion;
      api.heard(text);
      if(!plan)return api.seconds?feedback("Please say one move at a time, like move forward a tiny bit.",false):
        feedback("Voice movement is off. Enable it in Tools under Permissions, then ask again.");
      if(typeof plan==="string")return feedback(plan);
      // Announce manual review while showing the card. Wait for playback
      // before accepting a click, never queue a move behind speaker I/O.
      const cue=plan.automatic?null:api.speak(plan.reason+" Choose a permission or skip.").catch(()=>{
        if(alive())setError("Could not play the spoken update.");
      });
      let interruption="";
      let persist=false;
      api.preview(plan.automatic);
      const answer=await new Promise<"once"|"session"|"skip">(resolve=>{
        let timer:number;
        const finish=(choice:"once"|"session"|"skip",remember=false)=>{
          if(decision.current!==finish)return;
          if("arm" in plan && choice==="skip")interruption=plan.issue()||(!current.current.ready?"Robot feedback was lost.":"");
          persist=choice==="session" && remember && plan.offerSession;
          window.clearTimeout(timer);
          api.preview(false);decision.current=null;waitingMove=null;showDrive(null);resolve(choice);
        };
        waitingMove=plan;decision.current=finish;
        setStage(cue?"speaking":"driveReview");showDrive(plan);
        if(cue)void cue.then(()=>{if(decision.current===finish)setStage("driveReview");});
        if(plan.automatic)void wait(1200).then(()=>finish("session"),()=>finish("skip"));
        else timer=window.setTimeout(()=>finish(plan.automatic?"session":"skip"),plan.automatic?1200:30000);
      });
      if(!alive())return;
      if(answer==="skip"&&cue)await cue;
      if(!alive())return;
      const sessionReady=await unlocked();
      if(answer==="skip"||!plan.valid()||!current.current.ready||!sessionReady){
        if("arm" in plan){
          const why=interruption || plan.issue() || (!sessionReady?"Windows is locked.":!current.current.ready?"Robot feedback was lost.":"");
          return feedback(why||"Arm movement skipped.",!!why);
        }
        if(!alive())return;
        return feedback(plan.valid()&&answer==="skip"?"Movement skipped.":"Safety check. Movement canceled because the approval expired or controls changed. Ask again.");
      }
      if(!alive())return;
      let result:string;
      try{
        moving=true;
        if("arm" in plan){
          setStage("armMoving");
          const controller=new AbortController();
          motionAbort.current=controller;
          await current.current.motion.runArm(plan,answer==="once",controller.signal);
          return feedback("Arm target reached.",false);
        }
        setStage("driving");
        const enableSession=answer==="session" && plan.offerSession;
        // The click approves this request once. Only a successful move can
        // grant the next fresh recording permission for short moves.
        result=await current.current.motion.run(plan,answer==="once"||enableSession);
        if(enableSession && alive() && result==="Timer ended" && plan.valid()){
          current.current.motion.setSeconds(3);
          if(persist)current.current.saveShort?.();
        }
      }catch(e){
        if("arm" in plan)return feedback(e instanceof Error?e.message:"Arm movement stopped.");
        return feedback("Safety check. "+(e instanceof Error?e.message:"Drive unavailable."));
      }finally{moving=false;motionAbort.current=null;}
      if(!alive())return;
      if(result==="Timer ended")return feedback("The timed drive ended.",false);
      return feedback("Safety stop. "+result+".");
    }
    let nextRead=0, refreshing=false;
    let recordingMotion=false;
    const tick=async()=>{
      if(session.current!==key)return;
      if(!alive()||!panel.current){cancel();return;}
      // The normal UI poll sleeps when hidden. Keep the selected robot's
      // telemetry current without starting camera feeds or renewing input.
      if(auto&&(document.hidden||!current.current.ready)&&!refreshing&&performance.now()>=nextRead){
        nextRead=performance.now()+1000;refreshing=true;
        void current.current.refresh().catch(()=>{}).finally(()=>{refreshing=false;});
      }
      const review=decision.current;
      if(review && ((waitingMove && (!waitingMove.valid()||!current.current.ready))||!(await unlocked())))review("skip");
      if(moving){
        const reason=!current.current.ready?"Robot feedback lost":!(await unlocked())?"Session locked":"";
        if(reason && alive() && moving){
          if(motionAbort.current)motionAbort.current.abort();
          else current.current.motion.stop(reason);
        }
      }
      if(!alive())return;
      const id=request.current;
      if(!id)return;
      // A command link can change while the microphone transport survives.
      // Start a new recording instead of accepting an obsolete motion ticket.
      if(auto && recordingMotion && interrupted.current!==id){
        const live=current.current.motion.capture();
        if(recordingGeneration.current!==live.generation && (recordingGeneration.current!==null || live.eligible)){
          interrupted.current=id;
          setStage("connecting");
          await voice("cancel",id).catch(()=>{});
          return;
        }
      }
      try{
        const state=await voice<{stage:Stage;finish:boolean;db:number}>("pulse",id);
        if(request.current!==id||!alive())return;
        if(state.stage==="listening")plot(prev=>[...prev.slice(-39),Math.max(0,Math.min(1,((state.db??-90)+65)/55))]);
        setStage(state.finish&&state.stage!=="transcribing"?"finishing":state.stage);
      }catch{/* Start owns terminal errors. */}
    };
    // Keep the native two-second capture watchdog intact even in a minimized
    // window. A closed renderer cannot request another heartbeat.
    async function heartbeat(){
      while(session.current===key){
        await wait(120);
        if(session.current===key)await tick();
      }
    }
    try{
      const pkg=await whisper<Status>("status");
      if(!alive()||!pkg.installed)return;
      if(!robot)throw Error("Connect a robot first.");
      if(auto&&(!agent||draft))throw Error(draft?"Clear the draft before starting a conversation.":"Select an agent and enable robot tools first.");
      if(auto)current.current.motion.prepare(current.current.cameras.has([voiceArmsKey]));
      void heartbeat().catch(()=>{if(session.current===key)cancel();});
      let failures=0;
      do{
        plot([]);setStage("connecting");
        await requireLive();
        if(!alive())return;
        setStage("connecting");
        const id=crypto.randomUUID();
        setInFocus(document.hasFocus()&&!document.hidden);
        const ticket=current.current.motion.capture();
        const permissions=current.current.cameras;
        recordingMotion=!!ticket.grant || permissions.has([voiceArmsKey]);
        recordingGeneration.current=ticket.eligible?ticket.generation:null;
        const liftPrompt:PendingLift|null=awaitingArm;
        awaitingArm=null;
        const sidePrompt=awaitingSide;
        awaitingSide=null;
        request.current=id;
        let text:string;
        try{
          ({text}=await voice<{text:string}>("start",id,{robot,epoch:current.current.epoch,confirmed:true,conversation:auto}));
        }catch(error){
          if(!alive())return;
          request.current="";
          if(!auto)throw error;
          // A quiet listening window or OS lock is not an end-of-session command.
          if(/Windows session locked|No complete phrase detected|No clear speech|No speech detected/.test(String(error))){
            await wait(400);continue;
          }
          // Only retry acquisition. Never replay a transcript, agent request,
          // camera upload, speaker event or motion after an uncertain result.
          if(interrupted.current===id || /Microphone interrupted|Dictation cancelled|connection changed|session changed|fresh robot observations|Whisper is busy|timed? ?out/i.test(String(error))){
            setStage("waiting");
            await wait(Math.min(1500,300*(++failures)));
            continue;
          }
          throw error;
        }
        if(!alive())return;
        request.current="";
        if(interrupted.current===id)continue;
        failures=0;
        if(!auto){
          const next=draft+(draft&&!/\s$/.test(draft)?" ":"")+text;
          if(next.length>4000)throw Error("Draft too long. Shorten it and dictate again.");
          setDraft(next);setOpen(false);
          requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus());
          return;
        }
        if(/^(?:stop listening|end conversation|stop conversation)[.!?]*$/i.test(text.trim())){cancel();return;}
        if(!(await unlocked()))continue;
        if(!alive())return;
        if(!text.trim()||text.length>4000)throw Error("No usable transcript. Try again.");
        // Whisper sometimes returns speaker separators and inaudible tags.
        // Never remove a missing clause and execute the remainder.
        if(/\[(?:inaudible|unintelligible|blank_audio|silence|noise)\]|\((?:inaudible|unintelligible)\)/i.test(text)){
          setError("Robot mic couldn’t hear clearly. Please repeat.");
          setSafety("");
          continue;
        }
        setError("");
        setSafety("");
        const apiNow=current.current;
        const fleetRequest=apiNow.fleets.parse(text);
        if(fleetRequest){
          apiNow.motion.heard(text);
          if(typeof fleetRequest==="string"){await feedback(fleetRequest);continue;}
          const {fleet,move}=fleetRequest;
          if(!move){
            await feedback(await apiNow.fleets.execute(fleetRequest),false);
            continue;
          }
          const guard=apiNow.motion.guard(ticket);
          const limit=apiNow.motion.seconds;
          const valid=()=>alive() && guard() && current.current.ready && !current.current.motion.blocked() &&
            current.current.fleets.rows===apiNow.fleets.rows && current.current.transport===apiNow.transport;
          if(!limit || !valid() || fleets.rows!==apiNow.fleets.rows){
            await feedback(apiNow.motion.blocked()||"Check Voice movement and restart Conversation after changing fleets.");
            continue;
          }
          const controller=new AbortController();
          motionAbort.current=controller;
          moving=true;
          setMotionLabel("Fleet "+fleet.name+" · "+fleet.members.length+" robots · "+move.direction.replace("_"," ")+" · "+move.duration_ms/1000+" s");
          setStage("fleet");
          let result="Fleet movement canceled.";
          try{
            await wait(1200);
            if(!controller.signal.aborted && valid() && await unlocked())
              result=await apiNow.fleets.execute(fleetRequest,{valid,limit,signal:controller.signal});
          }catch{result="Fleet command unavailable. Check each robot.";}
          finally{controller.abort();moving=false;if(motionAbort.current===controller)motionAbort.current=null;}
          await feedback(result,!result.includes("timed move ended"));
          continue;
        }
        if(liftQuestion(text)){
          apiNow.motion.heard(text);
          await feedback(apiNow.motion.armStatus(),false);
          continue;
        }
        const direction=personSearch(text);
        if(direction){
          const api=current.current;
          api.motion.heard(text);
          const seconds=api.motion.seconds;
          if(!ticket.grant || !seconds || !permissions.has(["front_left"])){
            await feedback("To look for a person, enable Voice movement and Voice front left in Permissions.");
            continue;
          }
          const guard=api.motion.guard(ticket);
          const valid=()=>alive() && guard() && current.current.ready && current.current.epoch===api.epoch &&
            current.current.transport===api.transport && current.current.cameras.version===permissions.version &&
            !current.current.motion.blocked();
          if(!valid()){
            await feedback(api.motion.blocked()||"Controls or permissions changed. Ask me to look again.");
            continue;
          }
          const controller=new AbortController();
          motionAbort.current=controller;
          moving=true;
          setMotionLabel((direction==="turn_left"?"Left":"Right")+" · Front left camera · Up to "+Math.min(8,seconds)+" s");
          setStage("searching");
          let result="Person search stopped.";
          try{
            await wait(1200);
            if(!controller.signal.aborted && valid() && await unlocked()){
              result=await runPersonSearch({direction,seconds,signal:controller.signal,valid,
                read:()=>current.current.motion.readFrame(controller.signal),
                rotate:(side,until)=>current.current.motion.searchStep(side,until)});
            }
          }catch{result="I couldn’t start the local person detector.";}
          finally{
            controller.abort();
            if(motionAbort.current===controller)motionAbort.current=null;
            moving=false;
          }
          await feedback(result,!result.startsWith("I see"));
          continue;
        }
        const view=spokenCamera(text);
        const side=liftPrompt && !view?liftReply(text,liftPrompt.units):null;
        if(side && !liftPrompt?.valid()){
          await drive(text,"Please repeat the full arm request.");
          continue;
        }
        const arm=!view && (side||parseArm(text));
        if(arm){
          const plan=current.current.motion.planArm(ticket,arm,permissions.has([voiceArmsKey]));
          if(typeof plan==="string"){await drive(text,plan);continue;}
          const issue=()=>current.current.cameras.version!==permissions.version?
            "Permissions changed during the recording. Repeat the arm request.":plan.issue();
          await drive(text,issue()||{...plan,issue,valid:()=>!issue()});
          continue;
        }
        const units=!view && unspecifiedLift(text);
        if(units){
          const api=current.current;
          const guard=api.motion.armReplyGuard(ticket);
          const valid=()=>guard() && current.current.ready && current.current.epoch===api.epoch &&
            current.current.transport===api.transport && current.current.cameras.version===permissions.version;
          const blocked=api.motion.blocked();
          if(blocked||!valid()){
            await drive(text,blocked||"The control session changed. Please ask again.");
            continue;
          }
          api.motion.heard(text);
          const spoken=await feedback("Which arm should I "+(units>0?"raise":"lower")+", left, right, or both?",false);
          if(spoken && alive() && valid())awaitingArm={units,valid};
          continue;
        }
        // Local commands remain instant. An unfamiliar short drive can use
        // the selected model only during an authorized conversation recording.
        const reply=sidePrompt && !view?turnReply(text):null;
        if(reply && !sidePrompt?.()){
          await drive(text,"Please repeat the full turn request.");
          continue;
        }
        if(!view && needsTurnDirection(text)){
          const api=current.current;
          const valid=api.motion.guard(ticket);
          const blocked=api.motion.blocked();
          if(!ticket.grant || blocked || !valid()){
            await drive(text,!ticket.grant?"Voice movement is off. Say turn left or turn right to review a move.":blocked||"The control session changed. Please ask again.");
            continue;
          }
          api.motion.heard(text);
          const spoken=await feedback("Which way should I turn, left or right? You can include a duration.",false);
          if(spoken && alive() && valid()){
            const fresh=api.motion.guard(ticket);
            awaitingSide=()=>fresh() && current.current.ready && current.current.epoch===api.epoch &&
              current.current.transport===api.transport;
          }
          continue;
        }
        let plan=view?null:current.current.motion.plan(reply||text,ticket);
        const candidate=!view && plan===null && agentDriveCandidate(text);
        if(candidate && ticket.grant){
          const api=current.current;
          const valid=api.motion.guard(ticket);
          const blocked=api.motion.blocked();
          if(blocked || !valid()){
            await drive(text,blocked||"The control session changed. Please ask again.");
            continue;
          }
          pending.current=true;
          setStage("thinking");
          let answer="none";
          const timeout=window.setTimeout(()=>{if(alive())api.abort();},12000);
          try{answer=await api.classify(text);}
          catch{/* An unavailable classifier cannot authorize a move. */}
          finally{window.clearTimeout(timeout);if(alive())pending.current=false;}
          if(!alive())return;
          if(!(await unlocked()) || !alive() || !valid() || !current.current.ready ||
              api.transport!==current.current.transport || api.epoch!==current.current.epoch){
            if(alive())await drive(text,"Movement canceled. Please ask again.");
            continue;
          }
          plan=current.current.motion.plan(text,ticket,answer);
          if(!plan){
            await drive(text,"I’m not sure which way to move. Could you rephrase that?");
            continue;
          }
        }
        if(!view && !controlQuestion(text) && (plan!==null || candidate || driveAttempt(text))){
          await drive(text,plan);
          continue;
        }
        if(!view && voiceIntent(text)==="review"){
          current.current.motion.heard(text);
          await feedback("I didn’t run that action. I’m still listening.",false);
          continue;
        }
        if(view&&!vision){setError("Choose a vision-capable agent for camera questions.");continue;}
        const turnTransport=current.current.transport;
        const wanted=cameraSet(view);
        const initial=current.current.cameras;
        const approved=wanted.filter(k=>initial.has([k]));
        // An unspecified front view may use just the preapproved front lenses.
        const keys=view==="front" && approved.length?approved:wanted;
        const preapproved=initial.has(keys);
        let grantValid=()=>true;
        if(view&&!preapproved){
          const answer=await new Promise<"skip"|"once"|"session">(resolve=>{
            const finish=(choice:"skip"|"once"|"session")=>{
              if(decision.current!==finish)return;
              decision.current=null;ask(null);resolve(choice);
            };
            decision.current=finish;
            setStage("permission");ask({view,text});
          });
          if(!alive())return;
          if(answer==="skip"||!(await unlocked())||!alive())continue;
          if(answer==="session"){
            const granted=current.current.cameras.set(keys,true);
            if(!granted)continue;
            grantValid=granted;
          }
        }else{
          const send=await new Promise<boolean>(resolve=>{
            queued.current=approved=>{
              queued.current=null;
              showTranscript("");
              resolve(approved);
            };
            setStage("preview");
            showTranscript(text);
          });
          if(!alive())return;
          if(!send)continue;
        }
        // Never send a queued transcript after the workstation locks.
        if(!(await unlocked()))continue;
        if(!alive())return;
        await requireLive();
        if(!alive())return;
        if(turnTransport!==current.current.transport)continue;
        let image:Snapshot|undefined;
        if(view){
          const valid=()=>alive() && current.current.transport===turnTransport &&
            grantValid() &&
            (!preapproved || (current.current.cameras.version===initial.version && current.current.cameras.has(keys)));
          if(!valid())continue;
          setStage("camera");
          try{image=await capture(robot,keys.length===1?keys[0]!:view,keys);}
          catch{if(alive())setError("No fresh image. Please ask again.");continue;}
          if(!(await unlocked())||!valid()||!current.current.ready)continue;
        }
        setStage("thinking");pending.current=true;
        const again=await current.current.turn(text,alive,async(phrase,chat)=>{
          if(!alive())return;
          pending.current=false;
          await requireLive();
          if(!alive())return;
          setStage("speaking");
          await current.current.speak(phrase,chat);
        },image).catch(e=>{
          if(!alive())return false;
          setError(String(e instanceof Error?e.message:e).slice(0,160));
          return true;
        });
        if(!alive())return;
        pending.current=false;
        if(!again){setOpen(false);return;}
        await wait(550);
      }while(auto&&alive());
    }catch(e){if(alive())setError(String(e instanceof Error?e.message:e));}
    finally{
      if(session.current===key){if(auto)current.current.motion.end();session.current="";background.current=false;request.current="";pending.current=false;setStage(undefined);setHands(false);}
    }
  }
  function finish(){
    if(!request.current||stage!=="listening")return;
    setStage("finishing");
    void voice("finish",request.current).catch(()=>{});
  }
  const connected=!!robot&&!!epoch;
  return {busy:!!stage,transcript,submit,
    button:<div className="voice-buttons">
      <button ref={mic} type="button" className="voice-mic" data-conversation={conversation} data-live={!!stage}
        title={hands?"End conversation":stage?"Finish dictation":conversation?"Start conversation":"Dictate with the robot microphone"}
        aria-label={hands?"End conversation":stage?"Finish dictation":conversation?"Start conversation":"Robot microphone"}
        disabled={!stage&&disabled||!!stage&&!hands&&stage!=="listening"}
        onClick={()=>hands?cancel():stage?finish():void start(conversation)}>
        {stage?<Square size={14} fill="currentColor"/>:conversation?<AudioLines size={18}/>:<Mic size={17}/>}
      </button>
      {!stage&&<button type="button" aria-label="Voice mode" aria-expanded={menu} className="voice-options" title="Choose voice mode" disabled={disabled}
        onClick={()=>{setOpen(false);setMenu(v=>!v)}}><ChevronDown size={13}/></button>}
    </div>,
    panel:menu?<section ref={panel} className="voice-panel voice-modes" aria-label="Voice mode selection">
      <button type="button" aria-pressed={!conversation} onClick={()=>{choose(false);setMenu(false)}}>
        <Mic size={17}/><span>Dictation<small>Add speech to your draft</small></span>{!conversation&&<Check size={16}/>}
      </button>
      <button type="button" aria-pressed={conversation} onClick={()=>{choose(true);setMenu(false)}}>
        <AudioLines size={17}/><span>Conversation<small>Send speech from the robot microphone and device readings to {agent||"your agent"}. Replies play aloud even when minimized.</small></span>{conversation&&<Check size={16}/>}
      </button>
    </section>:open&&hands&&stage?<section ref={panel} className="voice-panel voice-conversation" aria-label="Voice input" data-stage={stage}>
      <div className="voice-title">
        <AudioLines size={16}/><strong title="Listening through the robot microphone">Conversation</strong>
        <span role="status">{labels[stage]}{stage==="listening"&&<>
          {cameras.has([voiceArmsKey])?" · Voice arms on":""}
          {!inFocus&&(motion.seconds||cameras.has([voiceArmsKey]))?" · Background enabled":""}
          {motion.seconds?" · Drive ≤ "+motion.seconds+" s":" · Voice movement off"}
        </>}</span>
        <button type="button" title="Stop conversation" aria-label="Stop conversation" onClick={cancel}><Square size={12} fill="currentColor"/></button>
      </div>
      {error&&<small role="status">{error}</small>}
      {safety&&<small className="voice-safety" role="alert">{safety}</small>}
      {stage==="fleet"&&<section className="voice-consent voice-drive" aria-label="Fleet move">
        <strong>{motionLabel}</strong>
        <small>30% speed · Microphone paused. Press any key in Studio to interrupt.</small>
        <button type="button" onClick={()=>motionAbort.current?.abort()}>Stop fleet move</button>
      </section>}
      {stage==="searching"&&<section className="voice-consent voice-drive" aria-label="Person search">
        <strong>{motionLabel}</strong>
        <small>Stops at the first person. Press any key in Studio to stop. Voice listening pauses during search.</small>
        <button type="button" onClick={()=>motionAbort.current?.abort()}>Stop search</button>
      </section>}
      {driveReview?<section className="voice-consent voice-drive" role="group" aria-label={"arm" in driveReview?"Voice arm review":"Voice movement review"}>
        <strong>{driveReview.label}</strong>
        {driveReview.automatic?<small>Starting shortly · Press any key in Studio to cancel</small>:
          <span className="voice-safety" role="alert">Safety check · {driveReview.reason} Confirm the {"arm" in driveReview?"arm movement":"full drive"} within 30 seconds.</span>}
        {driveReview.offerSession&&<small>Anyone nearby can request short moves, even while minimized. Your agent can interpret unfamiliar wording.</small>}
        <small>{driveReview.automatic?"Switching apps won’t stop this move.":"Keep Studio in focus."} Use Stop or any key in Studio during motion.</small>
        <div className="voice-actions">
          <button type="button" onClick={()=>decision.current?.("skip")}>Skip</button>
          {driveReview.offerSession&&<button type="button" disabled={stage!=="driveReview"} onClick={()=>decision.current?.("session")}>Allow up to 3 s this conversation</button>}
          {driveReview.offerSession&&saveShort&&<button type="button" disabled={stage!=="driveReview"} onClick={()=>decision.current?.("session",true)}>Allow and remember 3 s on this PC</button>}
          {!driveReview.automatic&&<button type="button" disabled={stage!=="driveReview"} className="voice-primary" onClick={()=>decision.current?.("once")}>Allow once</button>}
        </div>
        {driveReview.automatic&&<div className="voice-countdown" aria-hidden="true"/>}
      </section>:permission?<section className="voice-consent" aria-label="Voice camera permission">
        <strong>Share {cameraLabel(permission.view)} with {agent}?</strong>
        <span>{permission.text}</span>
        <small>One snapshot per request. Session access includes minimized use.</small>
        <div className="voice-actions">
          <button type="button" onClick={()=>decision.current?.("skip")}>Skip</button>
          <button type="button" onClick={()=>decision.current?.("session")}>Allow this session</button>
          <button type="button" className="voice-primary" onClick={()=>decision.current?.("once")}>Allow once</button>
        </div>
      </section>:<div className="voice-strip">
        <Waveform levels={levels}/>
        {stage==="listening"&&<button type="button" onClick={finish}>Send now</button>}
      </div>}
      {stage==="preview"&&<div className="voice-countdown" aria-hidden="true"/>}
    </section>:open&&<section ref={panel} className="voice-panel" aria-label="Voice input">
      <div className="voice-title"><AudioLines size={17}/><strong>{stage?name+" microphone":"Whisper Base"}</strong>
        <button type="button" aria-label={stage?"Cancel dictation":"Close voice input"} onClick={cancel}><X size={15}/></button>
      </div>
      {stage?<><Waveform levels={levels}/><div className="voice-actions">
        <span role="status">{labels[stage]}</span>
        {stage==="listening"&&<button type="button" className="voice-primary" onClick={finish}>Done</button>}
      </div><small>Whisper Base · CPU · Draft only · 20 s max</small></>:
        <VoicePackage connected={connected&&!disabled} record={()=>void start(conversation)} conversation={conversation}/>}
      {error&&<small role="alert">{error}</small>}
    </section>};
}

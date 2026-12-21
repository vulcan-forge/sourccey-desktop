"use client";
import {useEffect,useLayoutEffect,useRef,useState} from "react";
import type {useRobotWorkspace} from "../hooks/use-robot-workspace";
import {associated,clearance,plausible,steering,type Direction,type Frame,type Person} from "./follow-person";
import {traceMessage} from "./chat-activity";
import {ScanFace,X} from "lucide-react";

import {robotTool,type RobotSnapshot} from "../lib/robot-runtime";
async function readFrame(w:Workspace,signal:AbortSignal):Promise<Frame>{
  const id=w.selected!;
  const [camera,snapshot]=await Promise.all([
    robotTool<{jpegBase64:string;observedAt:number}>(id,"get_robot_camera",{camera:"front_left"},signal),
    robotTool<RobotSnapshot>(id,"get_robot_capabilities",{},signal)
  ]);
  const link=snapshot.connection;
  if(!link || link.status!=="connected" || link.linkEpoch!==w.runtime.connection?.linkEpoch ||
    snapshot.robotId!==id || !Number.isFinite(camera.observedAt))throw Error("Camera unavailable");
  const scan=link.observation?.telemetry.lidar as Frame["scan"];
  const age=(link.observationAgeSeconds??Infinity)+(scan?.age_s??Infinity);
  const image=new Blob([Uint8Array.from(atob(camera.jpegBase64),v=>v.charCodeAt(0))],{type:"image/jpeg"});
  return {image,at:camera.observedAt*1000,scan,scanAt:Date.now()-age*1000};
}

type Workspace=ReturnType<typeof useRobotWorkspace>;
type Detection={people:Person[];at:number;scanAt:number;range:number|null;serial:number};
const idle="Select the person to follow";
const stale="Waiting for fresh camera and LiDAR";
const message=(dir:Direction|null)=>dir==="forward"?"Forward":dir==="turn_left"?"Turn left":dir==="turn_right"?"Turn right":"Hold position";

export function FollowButton({w}:{w:Workspace}){
  return <button type="button" className="robot-subtle studio-follow-button" aria-pressed={!!w.studio.follow}
    onClick={()=>w.studio.follow?w.studio.closeFollow():w.studio.openFollow("follow")}><ScanFace size={15}/>Follow</button>;
}

export function FollowPanel({w}:{w:Workspace}){
  const mode=w.studio.follow!.mode;
  const canvas=useRef<HTMLCanvasElement>(null);
  const latest=useRef(w);
  const [people,setPeople]=useState<Person[]>([]);
  const [selected,select]=useState(false);
  const [hint,setHint]=useState("Loading on-device detector…");
  const [holding,setHolding]=useState(false);
  const [ready,setReady]=useState(false);
  const [guide,setGuide]=useState("Stand in view");
  const lock=useRef<Person|null>(null);
  const detection=useRef<Detection|null>(null);
  const hold=useRef<{id:number;start:number;serial:number;until:number;release?:()=>void;active?:()=>boolean}|null>(null);
  const look=mode==="find_left"?"turn_left":mode==="find_right"?"turn_right":null;
  const pointer=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{latest.current=w;});
  function record(status:string){
    const current=latest.current;
    if(current.chatId)current.appendMessages(current.chatId,[traceMessage({name:"follow_person",result:{status}},status)]);
  }
  function stop(reason:string,forget=false){
    const op=hold.current;
    hold.current=null;
    op?.release?.();
    if(op){setHolding(false);record(reason);}
    if(forget){lock.current=null;select(false);}
    setHint(reason);
  }
  function check(){
    const state=latest.current, pad=state.studio.speedControl.current;
    const arm=state.studio.armAgent.current?.({action:"inspect",robot_id:state.selected!});
    return state.rightOpen && state.robotView==="drive" && !!state.selected && state.connected.includes(state.selected) &&
      pad?.enabled && (!arm || ("status" in arm && arm.status==="idle")) &&
      document.hasFocus() && !document.hidden && !document.querySelector('dialog[open],[aria-modal="true"]');
  }
  function tick(){
    const frame=detection.current,now=Date.now(),op=hold.current;
    const recent=!!frame && now-frame.at>=0 && now-frame.at<480 && now-frame.scanAt>=0 && now-frame.scanAt<480;
    const available=!!(recent && frame && frame.range!==null && frame.range>=1.4 && check());
    setReady(available);
    if(!recent && frame){
      detection.current=null;setPeople([]);stop(stale,true);
      canvas.current?.getContext("2d")?.clearRect(0,0,canvas.current.width,canvas.current.height);
    }
    if(!op)return;
    if(!available || !frame || !pointer.current?.hasPointerCapture(op.id))return stop("Stopped · Check controls and clearance",true);
    if(!lock.current && (frame.people.length || !look))return stop("Search stopped · Select a person");
    const dir=lock.current?steering(lock.current):look;
    const t=performance.now();
    if(t-op.start>(lock.current?10000:2000))return stop("Release and hold again");
    if(op.release){
      if(t<op.until && op.active?.() && dir)return;
      if(t+30<op.until && !op.active?.())return stop("Driver released",true);
      op.release();op.release=undefined;
    }
    if(frame.serial===op.serial || !dir)return;
    op.serial=frame.serial;
    const duration=Math.min(180,440-Math.max(now-frame.at,now-frame.scanAt));
    if(duration<100)return stop(stale,true);
    op.until=t+duration;
    const lease=latest.current.studio.speedControl.current?.startMove(dir,.3,op.until);
    if(!lease)return stop("Drive unavailable",true);
    op.release=lease.release;
    op.active=lease.active;
    setHint(message(dir));
  }
  useLayoutEffect(()=>{
    const view=canvas.current!;
    let worker:Worker;
    try{worker=new Worker("/vision/person-worker.js");}
    catch{setHint("Unable to load the local detector");return;}
    let disposed=false,timer:number,serial=0,prevScan=0,scanTime=0,lastAt=0,waiting:Frame|undefined;
    let bitmap:ImageBitmap|undefined,lastImage:Uint8Array|undefined;
    const controller=new AbortController();
    const next=()=>{if(!disposed)timer=window.setTimeout(read,85);};
    const fail=()=>{
      detection.current=null;setPeople([]);setReady(false);
      stop("Detector unavailable · Check local vision support",true);
    };
    async function read(){
      if(disposed)return;
      try{
        if(document.hidden){next();return;}
        const frame=await readFrame(latest.current,controller.signal);
        if(disposed)return;
        const stamp=frame.scan?.scan?.timestamp_ns;
        if(stamp && stamp>prevScan){prevScan=stamp;scanTime=frame.scanAt;}
        frame.scanAt=scanTime;
        if(frame.at<=lastAt){next();return;}
        lastAt=frame.at;
        // A fresh transport timestamp does not prove the camera advanced.
        // Repeated bytes never refresh the operator's motion deadline.
        const bytes=new Uint8Array(await frame.image.arrayBuffer());
        if(disposed)return;
        if(lastImage?.length===bytes.length && bytes.every((v,i)=>v===lastImage![i])){next();return;}
        lastImage=bytes;
        const img=await createImageBitmap(frame.image);
        if(disposed){img.close();return;}
        bitmap=img;waiting=frame;
        const copy=await createImageBitmap(img);
        if(disposed){copy.close();return;}
        worker.postMessage(copy,[copy]);
      }catch{
        if(disposed)return;
        bitmap?.close();bitmap=undefined;waiting=undefined;
        detection.current=null;setPeople([]);setReady(false);stop("Waiting for front left camera",true);next();
      }
    }
    worker.onerror=fail;
    worker.onmessage=({data})=>{
      if(disposed)return;
      if(data.ready){setHint(stale);void read();return;}
      if(data.failed || !Array.isArray(data.people) || !waiting || !bitmap){fail();return;}
      const frame=waiting;waiting=undefined;
      const matches:Person[]=data.people;
      view.width=bitmap.width;view.height=bitmap.height;
      view.getContext("2d")?.drawImage(bitmap,0,0);bitmap.close();bitmap=undefined;
      const range=clearance(frame.scan);
      detection.current={people:matches,range,at:frame.at,scanAt:frame.scanAt,serial:++serial};
      setPeople(matches);
      if(lock.current){
        if(!associated(lock.current,matches))stop("Tracking lost · Select again",true);
        else lock.current=matches[0]!;
      }
      if(!lock.current && !hold.current)setHint(matches.length>1?"Multiple people · Wait for one":
        matches.length===1?idle:look?"Hold to search":"Waiting for a person");
      const suggestion=lock.current?steering(lock.current):!matches.length?look:null;
      const guide=range===null || Date.now()-scanTime>=480?stale:range<1.4?"Too close · Stopped":
        message(suggestion)+" · "+range.toFixed(1)+" m ahead";
      setGuide(guide);
      tick();
      latest.current.studio.followStatus.current=detection.current?
        {mode,people:matches.length,selected:!!lock.current,held:!!hold.current,guide,at:frame.at}:null;
      next();
    };
    const interrupt=()=>stop("Stopped",true);
    const other=(e:PointerEvent)=>{if(e.target!==pointer.current && hold.current)interrupt();};
    const key=()=>{if(hold.current)interrupt();};
    const watchdog=window.setInterval(tick,35);
    window.addEventListener("blur",interrupt);window.addEventListener("pagehide",interrupt);
    document.addEventListener("visibilitychange",interrupt);
    window.addEventListener("keydown",key,true);window.addEventListener("pointerdown",other,true);
    view.parentElement?.scrollIntoView({block:"nearest"});
    return ()=>{
      disposed=true;
      controller.abort();worker.terminate();bitmap?.close();
      clearInterval(watchdog);clearTimeout(timer);
      window.removeEventListener("blur",interrupt);window.removeEventListener("pagehide",interrupt);
      document.removeEventListener("visibilitychange",interrupt);
      window.removeEventListener("keydown",key,true);window.removeEventListener("pointerdown",other,true);
      interrupt();latest.current.studio.followStatus.current=null;
    };
    // The parent keys this session by robot, connection epoch and request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  const searching=!!look && !selected && !people.length;
  return <section className="studio-follow" aria-label="Follow a person">
    <header><strong>{holding?"Follow · Active":"Follow · Preview"}</strong><span>Front left · On device</span>
      <button aria-label="Close follow" onClick={()=>w.studio.closeFollow()}><X size={16}/></button></header>
    <div className="follow-frame">
      <canvas ref={canvas} width={640} height={480}/>
      {people.map((p,i)=><button type="button" aria-label={"Select person "+(i+1)} key={i}
        disabled={people.length!==1 || !plausible(p) || holding}
        aria-pressed={selected} style={{left:p.x*100+"%",top:p.y*100+"%",width:p.w*100+"%",height:p.h*100+"%"}}
        onClick={()=>{
          if(!associated(p,detection.current?.people??[]))return;
          lock.current=p;select(true);setHint("Person selected");
        }}>{Math.round(p.score*100)}%</button>)}
    </div>
    <div role="status"><strong>{hint}</strong><small>{guide}</small></div>
    <button type="button" className="hold-follow" ref={pointer} disabled={!holding && (!ready || !(selected || searching))}
      onPointerDown={e=>{
        if(!e.isPrimary || e.button!==0 || !e.isTrusted || hold.current || !check())return;
        e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);
        hold.current={id:e.pointerId,start:performance.now(),serial:-1,until:0};
        setHolding(true);record(searching?"Search held":"Follow held");tick();
      }}
      onPointerMove={e=>{
        const b=e.currentTarget.getBoundingClientRect();
        if(hold.current?.id===e.pointerId && (e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom))stop("Released");
      }}
      onPointerUp={()=>stop("Released")} onLostPointerCapture={()=>{if(hold.current)stop("Released");}}
      onPointerCancel={()=>stop("Cancelled")}>
      {holding?"Release to stop":searching?"Hold to search "+(look==="turn_left"?"left":"right"):"Hold to follow"}
    </button>
    <small>Keep the whole path clear. Side and rear blind spots · Release to stop.</small>
  </section>;
}

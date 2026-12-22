"use client";

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, ExternalLink, Map as MapIcon, Square } from "lucide-react";
import type { DesktopPackage } from "../lib/packages";
import "./package-slam.css";

type Feed = {robot:string;epoch:string;instance:string};
type Receipt = {waiting?:boolean;duplicate?:boolean;accepted?:boolean;tracking?:string};
const manage=<T,>(action:string,body?:object)=>invoke<T>("studio_slam",{action,body});

export function useSlamFeed(robot:string,epoch:string,name:string){
  const [feed,setFeed]=useState<Feed>();
  const [note,setNote]=useState("");
  const [error,setError]=useState("");
  const active=useRef<Feed|undefined>(undefined);
  const match=!!feed&&feed.robot===robot&&feed.epoch===epoch;
  async function start(live:boolean){
    if(live&&(!robot||!epoch))throw Error("Connect a LAN robot to start mapping.");
    setError("");
    const {instance}=await manage<{instance:string}>("start",robot&&epoch?{robot,epoch}:undefined);
    if(live){
      active.current={robot,epoch,instance};
      setNote("Waiting for LiDAR");
      setFeed(active.current);
    }
  }
  async function stop(){
    active.current=undefined;
    setFeed(undefined);
    await manage("stop");
  }
  useEffect(()=>{
    if(!feed)return;
    let closed=false;
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      if(closed||feed!==active.current)return;
      try{
        if(!match)throw Error("Mapping stopped after the robot connection changed.");
        const result=await manage<Receipt>("scan",feed);
        if(closed||feed!==active.current)return;
        if(result.waiting)setNote("Waiting for fresh LiDAR");
        else if(!result.duplicate)setNote(result.accepted?result.tracking==="tracking"?"Tracking":"Finding pose":"Scan rejected");
        // Single in-flight request. Slow scans never build a backlog.
        timer=setTimeout(poll,200);
      }catch(e){
        if(closed||feed!==active.current)return;
        setError(String(e));
        active.current=undefined;
        setFeed(undefined);
        await manage("stop",{instance:feed.instance}).catch(()=>{});
      }
    };
    void poll();
    return ()=>{closed=true;clearTimeout(timer);};
  },[feed,match]);
  return {robot,epoch,name,active:!!feed,note,error,start,stop,clear:()=>setError("")};
}
export type SlamFeed=ReturnType<typeof useSlamFeed>;

export function PackageSlam({ pkg, desktop, onChange, slam }: { pkg: DesktopPackage; desktop: boolean; onChange: () => Promise<void>; slam:SlamFeed }) {
  const [port, setPort] = useState(String(pkg.connection?.port || 7410));
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const m=pkg.managed;
  const waiting=!!pending||!desktop;
  const ready=!!slam.robot&&!!slam.epoch;
  async function run(action:string,fn:()=>Promise<unknown>){
    if(waiting)return;
    setPending(action);setError("");setConfirm(false);slam.clear();
    try{await fn();}
    catch(e){setError(String(e));}
    finally{await onChange();setPending("");}
  }
  function control(label:string,fn:()=>Promise<unknown>,disabled=false,primary=false){
    return <button type="button" className={primary?"discover-button":"package-secondary"} disabled={waiting||disabled} onClick={()=>void run(label,fn)}>
      {label==="Open map"?<ExternalLink size={14}/>:label==="Download SLAM"?<Download size={14}/>:label==="Start mapping"?<MapIcon size={14}/>:label==="Stop SLAM"?<Square size={13}/>:null}
      {pending===label?"Working…":label}</button>;
  }
  return <section className="package-slam" aria-label="Sourccey SLAM connection">
    {m?.running||pkg.status==="connected"?<>
      <div className="package-section-heading"><h4>{m?.running?"Studio service":"Local service connected"}</h4><span>Port {pkg.connection?.port}</span></div>
      <p className="package-note">{slam.active?slam.name+" · LiDAR only · "+slam.note:m?.running?"Saved map · Live input off":"Tracking: "+(pkg.connection?.summary?.tracking||"Waiting for observations")}</p>
      <div className="package-actions">
        {control("Open map",()=>invoke("open_slam_package"),false,true)}
        {m?.running?control("Stop SLAM",slam.stop):control("Disconnect SLAM",()=>invoke("disconnect_slam_package"))}
      </div>
    </>:<>
      {m?.supported&&pkg.status!=="offline"&&<>
        <div className="package-section-heading"><h4>Studio package</h4><span>v{m.version} · Windows x64</span></div>
        {!m.installed?<>
          <p className="package-note">Local map viewer and LiDAR mapping · {(m.bytes/1048576).toFixed(1)} MB</p>
          <div className="package-actions">
            {m.download&&control("Download SLAM",()=>manage("download"),false,true)}
            {control("Install from file",()=>manage("import"),false,!m.download)}
          </div>
        </>:<>
          <p className="package-note">{ready?"Use "+slam.name+"’s LiDAR to build a local map. No cameras or movement.":"Connect a LAN robot to start mapping."}</p>
          <div className="package-actions">
            {control("Start mapping",()=>slam.start(true),!ready,true)}
            {control("Start viewer",()=>slam.start(false))}
            {!confirm&&control("Remove",async()=>setConfirm(true))}
          </div>
          {confirm&&<div className="package-remove-confirm"><p>Remove SLAM? Your maps stay on this computer.</p>
            {control("Confirm removal",()=>manage("remove"))}
            <button type="button" onClick={()=>setConfirm(false)}>Keep SLAM</button></div>}
        </>}
      </>}
      <details className="slam-external" open={!m?.supported||pkg.status==="offline"}>
        <summary>Connect an existing service</summary>
        <form className="package-slam-form" onSubmit={e=>{e.preventDefault();void run("Connect SLAM",()=>invoke("connect_slam_package",{port:Number(port)}));}}>
          <label>Local port<input aria-label="SLAM port" type="number" min="1024" max="65535" value={port} onChange={e=>setPort(e.target.value)} disabled={waiting} required/></label>
          <button className="package-secondary" type="submit" disabled={waiting}>Connect SLAM</button>
        </form>
        {pkg.status==="offline"&&control("Forget connection",()=>invoke("disconnect_slam_package"))}
      </details>
    </>}
    {(error||slam.error)&&<p className="provider-error" role="alert">{error||slam.error}</p>}
  </section>;
}

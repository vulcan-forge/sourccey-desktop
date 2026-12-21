import {useEffect, useRef} from "react";
import type {useRobotWorkspace} from "./use-robot-workspace";
import type {Robot} from "../lib/protocol";

const key="studio.page-reload.v1";
function identity(robot:Robot) {
  return robot.bridgeId==="desktop-lan" && robot.ipAddress ? JSON.stringify([robot.id,robot.ipAddress,robot.commandPort,robot.observationPort]) : null;
}

// Only restore a just-reloaded tab. Never persist tokens, held inputs,
// arm targets, motor power or commands. Go through normal discovery.
export function useReloadRecovery(w:ReturnType<typeof useRobotWorkspace>) {
  const latest=useRef(w); latest.current=w;
  const restore=useRef<{identity:string;at:number;drive:boolean;phase:"scan"|"connect"}|null>(null);
  useEffect(()=>{
    const remember=()=>{
      const state=latest.current;
      const id=state.active && identity(state.active);
      try {
        if(!id || !state.selected || !state.connected.includes(state.selected) || state.discover) {
          sessionStorage.removeItem(key);
          return;
        }
        sessionStorage.setItem(key,JSON.stringify({identity:id,at:Date.now(),
          drive:state.rightOpen && state.robotView==="drive" &&
            !!document.querySelector('.studio-drive-lock[aria-pressed="true"]:enabled')}));
      } catch { /* Storage may be unavailable in a private session. */ }
    };
    window.addEventListener("pagehide",remember);
    const timer=setTimeout(()=>{
      try {
        const raw=sessionStorage.getItem(key);
        sessionStorage.removeItem(key);
        const navigation=performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming|undefined;
        if(!raw || navigation?.type!=="reload" || latest.current.selected || latest.current.transport!=="offline") return;
        const saved=JSON.parse(raw);
        if(typeof saved?.identity!=="string" || !Number.isFinite(saved.at) || Math.abs(Date.now()-saved.at)>45000) return;
        restore.current={...saved,phase:"scan"};
        void latest.current.scan();
      } catch { /* A manual scan remains available. */ }
    },0);
    return ()=>{clearTimeout(timer);window.removeEventListener("pagehide",remember);};
  },[]);
  useEffect(()=>{
    const pending=restore.current;
    if(!pending)return;
    if(w.error || Math.abs(Date.now()-pending.at)>45000){
      restore.current=null;return;
    }
    if(pending.phase==="scan" && w.transport==="online") {
      const matches=w.robots.filter(r=>identity(r)===pending.identity);
      if(matches.length!==1 || w.selected || w.connecting){ restore.current=null;return; }
      pending.phase="connect";
      w.connect(matches[0]!);
    } else if(pending.phase==="connect" && w.active && w.connected.includes(w.active.id)){
      restore.current=null;
      if(pending.drive===true && identity(w.active)===pending.identity) w.setRightOpen(true);
    }
  },[w]);
}

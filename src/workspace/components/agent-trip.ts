"use client";
import {useLayoutEffect,useRef,useState} from "react";
import type {SpeedControl} from "./studio-commands";

type Move={direction:string; speed:number; duration_ms:number};
type Grant={scope:string;chat:string|null};

// Auto-approval belongs to a foreground operator turn, never to model text,
// prior turns, a saved transcript, or data read from a tool.
export function matchesMove(text:string,move:Move,level:number) {
  const normalized=text.trim().replace(/\s+/g," ");
  // A bare "m" may mean metres. Never infer time from distance.
  const match=/^(?:please )?(?:move|go|drive|rotate|turn) (forward|backward|left|right|turn left|turn right|up|down) (?:for )?(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|hours?|h)(?: at (slow|medium|fast)(?: speed)?)?(?: please)?[.!]?$/i.exec(normalized);
  if(!match)return false;
  const [,dir,count,units,rate]=match;
  let direction=dir!.toLowerCase().replace(" ","_");
  if(/^(?:please )?(?:turn|rotate) /i.test(normalized)) {
    if(!["left","right"].includes(direction))return false;
    direction="turn_"+direction;
  }
  const factor=/^(?:ms|milli)/i.test(units!)?1:/^m/i.test(units!)?60000:/^h/i.test(units!)?3600000:1000;
  const speed=[.8,.9,1][rate?["slow","medium","fast"].indexOf(rate.toLowerCase()):level];
  return direction===move.direction && Number(count)*factor===move.duration_ms && speed===move.speed &&
    !["up","down"].includes(direction);
}

export function useTrip(scope:string,chat:string|null,driver:{current:SpeedControl|null}) {
  const grant=useRef<Grant|null>(null);
  const [auto,setAuto]=useState(false);
  const [label,setLabel]=useState("");
  const interaction=useRef(0);
  const running=useRef<null|((reason:string)=>void)>(null);
  const stop=()=>running.current?.("Stopped");
  function allow(on:boolean) {
    grant.current=on && scope ? {scope,chat}:null;
    setAuto(!!grant.current);
    if(!on)stop();
  }
  useLayoutEffect(()=>{
    const invalidate=()=>{
      grant.current=null;
      setAuto(false);
      running.current?.("Stopped");
    };
    const interrupt=()=>{
      ++interaction.current;
      running.current?.("Interrupted");
    };
    window.addEventListener("pagehide",invalidate);
    document.addEventListener("visibilitychange",invalidate);
    window.addEventListener("blur",invalidate);
    window.addEventListener("pointerdown",interrupt,true);
    window.addEventListener("keydown",interrupt,true);
    return ()=>{
      invalidate();
      window.removeEventListener("pagehide",invalidate);
      document.removeEventListener("visibilitychange",invalidate);
      window.removeEventListener("blur",invalidate);
      window.removeEventListener("pointerdown",interrupt,true);
      window.removeEventListener("keydown",interrupt,true);
    };
  },[scope,chat]);

  function begin(text:string){
    stop();
    const version=interaction.current;
    const approved=driver.current?.enabled?grant.current:null;
    const sent=performance.now();
    const level=driver.current?.level??1;
    return (move:Move)=>!!approved && grant.current===approved && approved.scope===scope && approved.chat===chat &&
      interaction.current===version && performance.now()-sent<30000 && matchesMove(text,move,level);
  }
  function start(move:Move,title:string,finish:(reason:string)=>void) {
    const pad=driver.current;
    if(!scope || !pad?.enabled || !document.hasFocus() || document.hidden || running.current)
      throw Error("Keep Studio in focus with Controls enabled.");
    const deadline=performance.now()+move.duration_ms;
    const hold=pad.startMove(move.direction,move.speed,deadline);
    if(!hold)throw Error("Drive unavailable. Check live controls.");
    setLabel(title);
    let timer:number;
    const end=(reason:string)=>{
      if(running.current!==end)return;
      running.current=null;
      clearTimeout(timer);
      hold.release();
      setLabel("");
      finish(reason);
    };
    running.current=end;
    const tick=()=>{
      const left=deadline-performance.now();
      if(left<=0)return end("Timer ended");
      const reason=!hold.active()?"Driver released":!driver.current?.enabled?"Controls unavailable":
        document.hidden || !document.hasFocus()?"Focus lost":
        document.querySelector('dialog[open],[aria-modal="true"]')?"Dialog opened":"";
      if(reason){
        end(reason);
        allow(false);
        return;
      }
      timer=window.setTimeout(tick,Math.min(left,50));
    };
    timer=window.setTimeout(tick,Math.min(50,move.duration_ms));
    return {status:"drive requested"};
  }
  return {start,begin,stop,label,allow,auto};
}

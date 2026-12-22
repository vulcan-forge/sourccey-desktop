"use client";
import {motionWait} from "../lib/voice-motion";
import {describeArm,type ArmRequest} from "../lib/voice-arms";
import {useLayoutEffect,useRef,useState} from "react";
export {voiceMove} from "../lib/voice-drive";
import type {SpeedControl} from "./studio-commands";

export type Move={direction:string; speed:number; duration_ms:number};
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

export const voiceLimits=[3,5,10,15,30,60] as const;
export const defaultVoiceLimit=60;
export type VoiceLimit=typeof voiceLimits[number];
const dialogOpen=()=>!!document.querySelector('dialog[open],[aria-modal="true"]');
const foreground=()=>document.hasFocus()&&!document.hidden&&!dialogOpen();
export type VoiceTicket={generation:number;grant:object|null;eligible:boolean};
export type VoiceArmPlan={arm:ArmRequest;issue:()=>string;automatic:boolean;offerSession:false;reason:string;label:string;valid:()=>boolean};
export type VoicePlan={move:Move;automatic:boolean;offerSession:boolean;reason:string;label:string;valid:()=>boolean};

export function useTrip(scope:string,chat:string|null,driver:{current:SpeedControl|null},
  saved:{voiceSeconds:VoiceLimit|null;drive:boolean}|null) {
  const grant=useRef<Grant|null>(null);
  const [auto,setAuto]=useState(false);
  const [voiceSeconds,setVoiceSeconds]=useState<VoiceLimit|null>(null);
  const voiceGrant=useRef<{limit:VoiceLimit}|null>(null);
  const generation=useRef(0);
  const voiceRunning=useRef(false);
  const backgroundRunning=useRef(false);
  // Automatic voice moves are scoped to the conversation, not window focus.
  const voiceReady=()=>!dialogOpen();
  const reserved=useRef(false);
  const [label,setLabel]=useState("");
  const interaction=useRef(0);
  const running=useRef<null|((reason:string)=>void)>(null);
  const stop=()=>running.current?.("Stopped");
  function allowVoice(limit:VoiceLimit|null){
    const allowed=limit && voiceLimits.includes(limit) && scope && chat && foreground()?limit:null;
    voiceGrant.current=allowed?{limit:allowed}:null;
    setVoiceSeconds(allowed);
    if(voiceRunning.current)stop();
  }
  function captureVoice():VoiceTicket{
    return {generation:generation.current,grant:voiceGrant.current,eligible:voiceReady() && !!driver.current?.enabled};
  }
  function interpretationGuard(ticket:VoiceTicket){
    const version=interaction.current;
    const level=driver.current?.level;
    const started=performance.now();
    return ()=>ticket.eligible && !!ticket.grant && ticket.grant===voiceGrant.current &&
      ticket.generation===generation.current && interaction.current===version && voiceReady() &&
      driver.current?.enabled===true && level===driver.current.level && performance.now()-started<12000;
  }
  function planVoice(ticket:VoiceTicket,move:Move):VoicePlan{
    const grant=voiceGrant.current;
    const version=interaction.current;
    const created=performance.now();
    const level=driver.current?.level;
    const automatic=!!grant && ticket.grant===grant && move.duration_ms<=grant.limit*1000;
    const reason=!grant?"Voice movement needs permission.":ticket.grant!==grant?"Permission changed during this recording.":
      automatic?"":("Your automatic approval covers up to "+grant.limit+" seconds.");
    const label=move.direction.replace("_"," ")+" · "+move.duration_ms/1000+" s · "+Math.round(100*move.speed)+"%";
    return {move,automatic,offerSession:!grant&&!ticket.grant&&move.duration_ms<=3000,reason,label,valid:()=>ticket.eligible && ticket.generation===generation.current &&
      (automatic?voiceReady():foreground()) && voiceGrant.current===grant && driver.current?.level===level &&
      performance.now()-created<(automatic?3000:30000) && (!automatic||version===interaction.current)};
  }
  function armReplyGuard(ticket:VoiceTicket){
    const version=interaction.current, started=performance.now();
    return ()=>ticket.eligible && ticket.generation===generation.current && voiceReady() &&
      driver.current?.enabled===true && interaction.current===version && performance.now()-started<15000;
  }
  function planArm(ticket:VoiceTicket,arm:ArmRequest,approved:boolean):VoiceArmPlan{
    const version=interaction.current;
    const created=performance.now();
    const automatic=approved && arm.kind==="lift";
    const reason=arm.kind==="target"?"Check arm clearance and the target.":"Enable Voice arms in Permissions for small lifts without clicking.";
    function issue(){
      if(!ticket.eligible||!(automatic?voiceReady():foreground()))return "Open Studio to review this arm request.";
      if(ticket.generation!==generation.current)return "The control session changed. Please repeat the request.";
      if(!driver.current?.enabled)return "Manual control is no longer available.";
      if(automatic&&version!==interaction.current)return "A key press or click canceled the arm movement.";
      if(performance.now()-created>=(automatic?3000:30000))return automatic?
        "The arm countdown was delayed. Please ask again.":arm.kind==="lift"?
          "The 30 second arm review timed out. Enable Voice arms for small lifts.":"The 30 second target review timed out.";
      return "";
    }
    return {arm,automatic,offerSession:false,reason,label:describeArm(arm),issue,valid:()=>!issue()};
  }
  function allow(on:boolean) {
    grant.current=on && scope ? {scope,chat}:null;
    setAuto(!!grant.current);
    if(!on)stop();
  }
  const preferences=useRef(saved);
  useLayoutEffect(()=>{preferences.current=saved;},[saved]);
  useLayoutEffect(()=>{
    function restore(){
      if(!chat||!scope)return;
      const limit=preferences.current?.voiceSeconds;
      if(limit && !voiceGrant.current){
        voiceGrant.current={limit};
        setVoiceSeconds(limit);
      }
      if(preferences.current?.drive && !grant.current){
        grant.current={scope,chat};
        setAuto(true);
      }
    }
    restore();
    const invalidate=(event?:Event)=>{
      // Preserve voice grants across window changes, never across sessions.
      const keepVoice=event && event.type!=="pagehide";
      if(!keepVoice){
        ++generation.current;
        voiceGrant.current=null;
        setVoiceSeconds(null);
      }
      grant.current=null;
      setAuto(false);
      if(!keepVoice||!backgroundRunning.current)running.current?.(event?"Focus lost":"Session changed");
      if(event && event.type!=="pagehide")restore();
    };
    const interrupt=(event:Event)=>{
      // A key used to stop voice motion must not also start a manual drive.
      if((voiceRunning.current||reserved.current) && event.type==="keydown"){
        event.preventDefault();
        event.stopImmediatePropagation();
      }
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
    const approved=driver.current?.enabled&&foreground()?grant.current:null;
    const sent=performance.now();
    const level=driver.current?.level??1;
    return (move:Move)=>!!approved && grant.current===approved && approved.scope===scope && approved.chat===chat &&
      interaction.current===version && performance.now()-sent<30000 && matchesMove(text,move,level);
  }
  function start(move:Move,title:string,finish:(reason:string)=>void,voice=false,allowBackground=false) {
    const pad=driver.current;
    const backgroundMove=voice && allowBackground;
    if(!scope || !pad?.enabled || !(backgroundMove?voiceReady():foreground()) || running.current)
      throw Error("Keep Studio in focus with Controls enabled.");
    const deadline=performance.now()+move.duration_ms;
    const hold=pad.startMove(move.direction,move.speed,deadline,backgroundMove);
    if(!hold)throw Error("Drive unavailable. Check live controls.");
    voiceRunning.current=voice;
    backgroundRunning.current=backgroundMove;
    setLabel(title);
    let timer:number;
    const end=(reason:string)=>{
      if(running.current!==end)return;
      running.current=null;
      voiceRunning.current=false;
      backgroundRunning.current=false;
      clearTimeout(timer);
      hold.release();
      setLabel("");
      finish(reason);
    };
    running.current=end;
    function schedule(ms:number){
      if(backgroundMove)void motionWait(ms).then(tick,()=>end("Session locked or unavailable"));
      else timer=window.setTimeout(tick,ms);
    }
    const tick=()=>{
      if(running.current!==end)return;
      const left=deadline-performance.now();
      const reason=left>0&&!hold.active()?"Driver released":!driver.current?.enabled?"Controls unavailable":
        !backgroundMove && (document.hidden || !document.hasFocus())?"Focus lost":
        document.querySelector('dialog[open],[aria-modal="true"]')?"Dialog opened":"";
      if(reason){
        end(reason);
        if(!preferences.current?.drive)allow(false);
        if(!preferences.current?.voiceSeconds)allowVoice(null);
        return;
      }
      if(left<=0)return end("Timer ended");
      if(backgroundMove)hold.pulse();
      schedule(Math.min(left,50));
    };
    schedule(Math.min(50,move.duration_ms));
    return {status:"drive requested"};
  }
  return {start,begin,stop,label,allow,auto,voiceSeconds,allowVoice,captureVoice,planVoice,planArm,armReplyGuard,interpretationGuard,
    previewVoice:(on:boolean)=>{reserved.current=on;},
    endConversation:()=>{
      if(voiceRunning.current)stop();
      if(!preferences.current?.voiceSeconds)allowVoice(null);
    },
    stopVoice:(reason:string)=>{
      if(voiceRunning.current){
        running.current?.(reason);
        if(!preferences.current?.voiceSeconds)allowVoice(null);
      }
    }};

}

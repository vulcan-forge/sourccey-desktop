"use client";
import {useEffect, useImperativeHandle, useLayoutEffect, useRef, useState} from "react";
import {ArrowRight, ChevronDown, Minus, Plus, Square} from "lucide-react";
import {completePose,returnToPose} from "./calibration-pose";
import {motionWait} from "../lib/voice-motion";
import {armFailure,describeArm,type ArmRunner} from "../lib/voice-arms";
import type {ArmHandler} from "./studio-commands";
import {JointStep, useJointFeedback} from "./manual-instruments";

export const joints = ["shoulder_pan","shoulder_lift","elbow_flex","wrist_flex","wrist_roll","gripper"];
const sides = ["left","right"] as const;
type Side = typeof sides[number];
const label = (s:string)=>s.replaceAll("_"," ");
const low = (joint:string)=>joint==="gripper"?0:-100;
export type ArmPlan = {side:Side;joint:string;target?:number;delta?:number;step?:number};
export function validPlan(plan:ArmPlan) {
  if (!plan || !sides.includes(plan.side) || !joints.includes(plan.joint)) return false;
  const {step,target,delta} = plan;
  return Object.keys(plan).every(k=>["joint","side","target","step","delta"].includes(k))
    && (step===undefined || (Number.isFinite(step) && step>=0.1 && step<=100))
    && (target===undefined || (Number.isFinite(target) && target>=low(plan.joint) && target<=100))
    && (delta===undefined || (Number.isFinite(delta) && Math.abs(delta)<=10 && delta!==0))
    && (target===undefined || delta===undefined);
}
export type ArmControl = React.MutableRefObject<((execute:boolean)=>string)|null>;
type Props = {
  hostFault?:string;voiceArm?:React.Ref<ArmRunner>;driveBusy?:()=>boolean;
  control:ArmControl; agent?:React.Ref<ArmHandler>; expand?:object;
  readFeedback?:(signal:AbortSignal)=>Promise<void>;
  enabled:boolean; positions?:Record<string,number>; available:(side:Side)=>boolean;
  absolute?:boolean; streaming?:boolean;
  pose?:Record<string,number>|null; sequence?:number;
  busy:(side:Side)=>boolean; send:(side:Side,joint:string,target:number,jogDirection?:number,signal?:AbortSignal)=>Promise<boolean>;
  plan?:ArmPlan; fault?:number|string; desktop?:boolean;
};
type Motion = {reset?:boolean;source?:"chat"|"voice";background?:boolean;side:Side;joint:string;target?:number;direction:number;step:number};
// Draft controls only edit text. No timer in this component has a motor callback.
function TargetStep({name,disabled,adjust,sign}:{
  name:string; disabled:boolean; adjust:()=>void; sign:number
}) {
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const latest=useRef(adjust);
  useLayoutEffect(()=>{latest.current=adjust;},[adjust]);
  const used=useRef(false);
  const stop=()=>{ clearTimeout(timer.current);timer.current=undefined; };
  useEffect(()=>{
    window.addEventListener("blur",stop);
    document.addEventListener("visibilitychange",stop);
    return ()=>{stop();window.removeEventListener("blur",stop);document.removeEventListener("visibilitychange",stop);};
  },[]);
  useEffect(()=>{if(disabled)stop();},[disabled]);
  const begin=()=>{
    if (disabled || timer.current!==undefined) return;
    used.current=true; latest.current();
    const repeat=()=>{latest.current();timer.current=setTimeout(repeat,110);};
    timer.current=setTimeout(repeat,325);
  };
  return <button type="button" className="arm-adjust" title="Edit target only · Press Go to move" disabled={disabled} aria-label={name}
    onPointerDown={e=>{
      if (e.button!==0 || !e.isPrimary) return;
      e.currentTarget.focus({preventScroll:true}); e.currentTarget.setPointerCapture(e.pointerId);begin();
    }}
    onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop} onBlur={stop}
    onContextMenu={e=>e.preventDefault()}
    onKeyDown={e=>{
      if(e.key==="Escape")stop();
      if(e.key==="Enter" || e.key===" "){e.preventDefault();if(!e.repeat)begin();}
    }}
    onKeyUp={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();stop();used.current=false;}}}
    onClick={e=>{if(!used.current && e.detail===0)latest.current();used.current=false;}}>
    {sign<0?<Minus size={14}/>:<Plus size={14}/>}
  </button>;
}
const round=(value:number)=>Math.round(value*10000)/10000;
export function ArmPanel(props:Props) {
  const {enabled,positions,available,busy,plan,desktop}=props;
  const feedback=useJointFeedback(positions,enabled);
  const [size,setSize]=useState("100");
  const step=Number(size);
  const stream=props.streaming!==false;
  // A still-open pre-upgrade bridge can accept at most five units per
  // 100 ms tick. Keep its previous hold behavior until Desktop restarts.
  const jogRate=stream?step:Math.min(50,step);
  const [chosen,choose]=useState({left:joints[0]!,right:joints[0]!});
  const [targets,fill]=useState({left:"",right:""});
  const [note,message]=useState("");
  const [running,setRunning]=useState<Motion>();
  const targeting=running?.target!=null;
  const canReset=step>=.1 && step<=100 && enabled && stream && props.absolute!==false && sides.every(available)
    && completePose(props.pose) && completePose(positions) && Number.isFinite(props.sequence);
  const heldButton=useRef<HTMLButtonElement|null>(null);
  const heldKey=useRef<string|undefined>(undefined);
  const tapButton=useRef<HTMLButtonElement|null>(null);
  const [lastStep,markStep]=useState(0);
  const details=useRef<HTMLDetailsElement>(null);
  const current=useRef(props);
  useLayoutEffect(()=>{current.current=props;});
  const motion=useRef<Motion|undefined>(undefined);
  const press=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const suppress=useRef(false);
  const sending=useRef<AbortController|undefined>(undefined);
  const last=useRef(-Infinity);
  const preview=useRef<{plan:ArmPlan;target:number;at:number}|null>(null);
  const at=(side:Side,joint:string)=>current.current.positions?.[side+"_"+joint+".pos"];
  // Re-reading a cached native snapshot does not advance the encoder clock.
  const feedbackId=()=>current.current.sequence ?? current.current.positions;
  function cancel() {
    clearTimeout(press.current); press.current=undefined;
    if (motion.current?.source) message(old=>/^(Voice|Chat) ·/.test(old)?"Arm movement stopped":old);
    else if (motion.current?.reset) message(old=>old.startsWith("Resetting ")?"Reset stopped":old);
    if (motion.current) markStep(performance.now());
    motion.current=undefined;
    if (sending.current) sending.current.abort();
    sending.current=undefined;
    setRunning(undefined);
  }
  useEffect(()=>{
    const halt=()=>{suppress.current=true;cancel();};
    const blur=()=>{if(!motion.current?.background)halt();};
    const key=(e:KeyboardEvent)=>{
      if (e.key!=="Escape" || (!motion.current && !press.current)) return;
      // First Escape cancels the active command and keeps feedback in view.
      e.preventDefault(); e.stopPropagation(); halt(); message("Input cancelled");
    };
    window.addEventListener("blur",blur);
    window.addEventListener("keydown",key,true);
    document.addEventListener("visibilitychange",blur);
    return ()=>{
      clearTimeout(press.current); motion.current=undefined; if (sending.current) sending.current.abort();
      window.removeEventListener("blur",blur);
      window.removeEventListener("keydown",key,true);
      document.removeEventListener("visibilitychange",blur);
    };
  },[]);
  useEffect(()=>{
    preview.current=null;
    if (motion.current || press.current) suppress.current=true;
    cancel();
  },[props.fault]);
  // Desktop normally reads at 1 Hz. During a jog or target move, sample
  // after the servo has had time to move, not just at command submission.
  // Web already receives pushed observations.
  useEffect(()=>{
    // After a tap or release, keep reading briefly so that reversing direction
    // starts from the actual endpoint, even if the last step was still in flight.
    if (!enabled || (!running && !lastStep) || !props.readFeedback) return;
    const deadline=running?Infinity:lastStep+1800;
    const controller=new AbortController();
    const read=async()=>{
      if (motion.current!==running || controller.signal.aborted || performance.now()>deadline) return;
      try {
        await current.current.readFeedback?.(controller.signal);
      } catch {
        if (motion.current===running && !controller.signal.aborted) cancel();
        return;
      }
      if(controller.signal.aborted)return;
      if(running?.background){
        try{await motionWait(45);}
        catch{if(!controller.signal.aborted && motion.current===running)cancel();return;}
        void read();
      }else timer=setTimeout(read,running?.reset?45:running?65:110);
    };
    let timer:ReturnType<typeof setTimeout>|undefined;
    if(running?.background)void read();
    else timer=setTimeout(read,running?.reset?0:80);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[enabled,running,lastStep,props.readFeedback]);
  useEffect(()=>{
    if (!enabled || (running?.reset ? !canReset : running && !available(running.side))) {
      preview.current=null;
      suppress.current=true;
      cancel();
    }
  },[enabled,available,running,canReset]);
  useEffect(()=>{
    if (!plan) return;
    cancel();
    if (plan.step!==undefined) setSize(String(plan.step));
    const {side,joint}=plan;
    const position=at(side,joint);
    const target=plan.target ?? (position!=null && plan.delta!=null ? Math.round((position+plan.delta)*100)/100 : undefined);
    preview.current=target!=null && current.current.enabled && current.current.available(side)
      ? {plan,target,at:performance.now()} : null;
    choose(prev=>({...prev,[side]:joint}));
    fill(prev=>({...prev,[side]:target==null?"":String(target)}));
    if (details.current) {
      details.current.open=true;
      details.current.scrollIntoView({block:"nearest"});
    }
  },[plan]);
  async function send(side:Side,joint:string,target:number,jogDirection?:number) {
    const controlled=!!motion.current?.source;
    const delta=target-(at(side,joint)??NaN);
    if(controlled){
      if(sending.current)throw Error("An arm command is already pending.");
      if(!current.current.enabled || !current.current.available(side))throw Error("The "+side+" arm is no longer ready.");
      if((document.hidden&&!motion.current?.background) || !details.current?.open)throw Error("Keep arm controls open during the move.");
      if(!Number.isFinite(delta))throw Error("Missing joint position.");
      // A new encoder reading can arrive between planning and sending.
      // Do not send a zero step. The caller still checks settled feedback.
      if(!delta)return true;
    }else if (sending.current || !current.current.enabled || !current.current.available(side) ||
        document.hidden || !details.current?.open || !Number.isFinite(delta) || !delta) return false;
    const request=new AbortController();
    sending.current=request;
    last.current=performance.now();
    let expired=false;
    const expire=()=>{if(sending.current===request){expired=true;request.abort();}};
    const timeout=motion.current?.background?undefined:setTimeout(expire,current.current.desktop?265:220);
    if(motion.current?.background)void motionWait(265).then(expire,expire);
    feedback.watch(side,joint,delta);
    try {
      const accepted=await Promise.race([
        current.current.send(side,joint,target,jogDirection,request.signal),
        new Promise<false>(resolve=>request.signal.addEventListener("abort",()=>resolve(false),{once:true}))
      ]);
      if(controlled && !accepted)throw Error(expired?"Joint command timed out":"Input interrupted");
      if (accepted && !motion.current && current.current.enabled) markStep(performance.now());
      return accepted;
    }
    catch (e) {
      if(controlled)throw Error(armFailure(e instanceof Error?e.message:""));
      message(e instanceof Error?e.message:"Step failed");return false;
    }
    finally {
      clearTimeout(timeout);
      if(sending.current===request) sending.current=undefined;
    }
  }
  // An absolute move has one destination. Renew the same short-lived command
  // while observing progress over a bounded window. Never step the destination or
  // resurrect an expired move after a delayed frame, stop or reconnection.
  async function move(job:Motion, tap=false) {
    if (motion.current || sending.current) {message("Finishing the previous command");return;}
    if (current.current.absolute===false) {message("Restart Desktop to enable joint targets");return;}
    cancel(); preview.current=null; message("");
    const {side,joint,direction}=job;
    motion.current=job;setRunning(job);
    const start=performance.now(), epoch=current.current.fault;
    const valid=()=>motion.current===job && current.current.fault===epoch &&
      current.current.enabled && current.current.available(side) && !document.hidden && !!details.current?.open;
    const pause=(delay:number)=>new Promise<void>(resolve=>setTimeout(resolve,delay));
    const clamp=(n:number)=>round(Math.max(low(joint),Math.min(100,n)));
    try {
      const delay=175-(start-last.current);
      if (delay>0) await pause(delay);
      if (!valid()) return;
      // A late observation (or a suspended renderer) must never start a
      // queued motion. Bound the wait even when native IPC ignores abort.
      if (current.current.readFeedback) {
        const signal=AbortSignal.timeout(600);
        try {
          const read=current.current.readFeedback(signal);
          const ready=await Promise.race([
            read.then(()=>new Promise<boolean>(resolve=>requestAnimationFrame(()=>resolve(true)))),
            new Promise<false>(resolve=>signal.addEventListener("abort",()=>resolve(false),{once:true}))
          ]);
          if(!ready || signal.aborted) {if(valid())message("Position unavailable · Try again");return;}
        } catch {if(valid())message("Position unavailable · Try again");return;}
      }
      if (!valid() || performance.now()-start>800) return;
      const initial=at(side,joint);
      if (initial==null || !Number.isFinite(initial)) {message("Waiting for joint position");return;}
      if (job.target!=null) {
        const target=tap?clamp(initial+direction*job.step):job.target;
        if (tap) fill(prev=>({...prev,[side]:String(target)}));
        if (target===initial) return;
        const sign=Math.sign(target-initial);
        const tolerance=Math.min(.35,Math.abs(target-initial)/2);
        const budget=current.current.desktop?265:220; // wire leases 300 / 250 ms
        const period=stream?90:175;
        let best=initial, progressAt=performance.now(), stableAt=0;
        let nextSend=0, sent=0, sample=feedbackId(), sampledAt=progressAt;
        // Never integrate measured error into an absolute command. The wire
        // value stays identical through encoder quantization and short pauses.
        while(valid()) {
          const now=performance.now(), value=at(side,joint);
          if (value==null || !Number.isFinite(value)) {message("Position unavailable");return;}
          if (feedbackId()!==sample) {sample=feedbackId();sampledAt=now;}
          if (now-sampledAt>=budget || (sent && now-sent>=budget && !stableAt)) {
            message("Feedback delayed · Motion paused");return;
          }
          const error=(target-value)*sign;
          if (Math.abs(error)<=tolerance) {
            if(!stableAt) stableAt=now;
            // Keep observing beyond expiry before declaring success. Never
            // restart a finished move after the last packet has expired.
            if(now-stableAt>=420) {message("Target reached");return;}
          } else {
            if(stableAt && now-sent>=budget) {
              message("Settled at "+value.toFixed(2)+" · Target "+target);return;
            }
            stableAt=0;
            if (error<0 || (value-best)*sign < -1) {
              message("Motion paused · Check position");return;
            }
            if ((value-best)*sign>=.12) {best=value;progressAt=now;}
            if (now-progressAt>=650 || now-start>=10000) {
              message(best===initial ? side+" "+label(joint)+" · No movement confirmed"
                : "Motion paused at "+value.toFixed(2)+" · Target "+target);return;
            }
            if (now>=nextSend) {
              if (!await send(side,joint,target)) {
                if(valid()) message("Target unavailable · Check arm status");
                return;
              }
              sent=last.current;nextSend=sent+period;
            }
          }
          await pause(12);
        }
        return;
      }
      // Step is units per second while held. Integrate even before the first
      // encoder tick, but bound tracking error and stop on a stalled joint.
      const lift=stream && joint==="shoulder_lift";
      const interval=stream?(lift?40:50):100;
      // Leave two encoder ticks of headroom for the bridge's independent
      // position check. A fast hold still advances at the selected rate.
      const leadLimit=stream?Math.min(16,Math.max(1,job.step*.16)):5;
      const started=performance.now();
      let planned=initial, observed=initial, progressAt=started, tick=started-interval;
      let sample=feedbackId(), sampledAt=progressAt;
      const limit=direction>0?100:low(joint);
      while (valid() && planned!==limit) {
        const now=performance.now(), position=at(side,joint);
        if (sample!==feedbackId()) {sample=feedbackId();sampledAt=now;}
        if (position==null || !Number.isFinite(position) || now-sampledAt>220 || now-tick>220 || now-start>35000) {
          message("Motion paused · Check position");break;
        }
        const change=(position-observed)*direction;
        if (change<-.5 || (position-planned)*direction>.5) {message("Position changed · Hold again");break;}
        if (change>=Math.min(.04,job.step/2)) {observed=position;progressAt=now;}
        if (now-progressAt>(job.step>=10?600:1500)) {message(side+" "+label(joint)+" · No movement confirmed");break;}
        // Integrate wall time, including transport time. Limit one delayed
        // frame to 75 ms of travel instead of sending a catch-up jump.
        // Native IPC may finish two serialized requests in a burst. Pace
        // from the acknowledgement too, so the next jog clears its rate gate.
        const stride=job.step*Math.min(stream?75:120,now-tick)/1000;
        tick=now;
        const lead=(planned-position)*direction;
        // A loaded lift can lag the requested rate. Ease in over four ticks
        // and use only part of the remaining headroom per tick so delayed
        // encoder samples do not alternate bursts with long pauses.
        const room=leadLimit-lead;
        const ramp=lift?Math.min(1,(now-started+interval)/160):1;
        const advance=round(Math.min(stride*ramp,lift?room*.5:room));
        if (advance<=.0001 || lead+advance<=0) {await pause(interval);continue;}
        const next=clamp(planned+direction*advance);
        if ((next-planned)*direction<=0) break;
        if (!await send(side,joint,next,direction)) {
          if(valid()) message("Jog paused · Check arm status");
          break;
        }
        planned=next;
        if (valid()) fill(old=>({...old,[side]:String(next)}));
        await pause(Math.max(stream?26:5,interval-(performance.now()-tick)));
      }
    } finally { if (motion.current===job) cancel(); }
  }
  function expandArms(){
    if(details.current){
      details.current.open=true;
      details.current.scrollIntoView({block:"nearest"});
    }
  }
  useEffect(()=>{if(props.expand)expandArms();},[props.expand]);
  useImperativeHandle<ArmHandler,ArmHandler>(props.agent,()=>args=>{
    const {action,side,joint,target}=args;
    const active=motion.current;
    if(action==="inspect")return {status:active?.reset?"resetting":active?"moving":"idle",
      open:!!details.current?.open,enabled,step,canReset:canReset&&!active,chosen,targets,note,
      available:{left:available("left"),right:available("right")}};
    if(action==="cancel_arm"){
      preview.current=null;suppress.current=true;cancel();
      return {status:"cancelled",physicalCompletionConfirmed:false};
    }
    if(action==="open_arms"){expandArms();return {status:"opened"};}
    if(active||press.current||heldButton.current||sending.current)return {error:"Arm input is busy."};
    if(!details.current?.open || document.hidden)return {error:"Open Arm joints first."};
    const rate=args.step??step;
    if(!Number.isFinite(rate)||rate<.1||rate>100)return {error:"Step must be 0.1 to 100."};
    if(action==="set_step" && args.step!=null){setSize(String(rate));return {status:"updated",step:rate};}
    if(action==="reset_arms"){
      if(!canReset || !props.pose)return {error:"Enable controls and check both arms and calibration."};
      setSize(String(rate));
      void resetArms(rate);
      return {status:"requested",step:rate,physicalCompletionConfirmed:false};
    }
    if((action!=="preview" && action!=="target") || !side || !joint || target==null || !validPlan({side,joint,target}))
      return {error:"Provide side, joint and a valid absolute target."};
    const position=at(side,joint);
    if(action==="target" && (!enabled || !available(side) || props.absolute===false || position==null || !Number.isFinite(position)))
      return {error:"Check arm availability and live controls."};
    preview.current=null;
    choose(old=>({...old,[side]:joint}));
    fill(old=>({...old,[side]:String(target)}));
    if(action==="preview")return {status:"prepared",side,joint,target};
    void move({side,joint,target,step:2,direction:Math.sign(target-position!)});
    return {status:"requested",side,joint,target,physicalCompletionConfirmed:false};
  });
  useImperativeHandle(props.control,()=>(execute:boolean)=>{
      if(!execute){preview.current=null;cancel();return "Arm input cancelled. The last packet expires within 300 ms.";}
      if(props.absolute===false) return "Restart Desktop to enable joint targets.";
      if(!plan || !details.current?.open || running || !enabled || !available(plan.side)) return "Open Arm joints with live controls and prepare a target first.";
      const {side,joint}=plan;
      const value=at(side,joint), target=Number(targets[side]);
      const prepared=preview.current;
      if(!prepared || prepared.plan!==plan || performance.now()-prepared.at>60000 || prepared.target!==target)
        return "Prepare a fresh target in chat or use Go in Arm joints.";
      preview.current=null;
      if(value==null || chosen[side]!==joint || !targets[side] || !validPlan({side,joint,target})) return "Check the selected joint and target.";
      void move({side,joint,step:2,target,direction:Math.sign(target-value)});
      return "Requested "+side+" "+label(joint)+" to "+target+". Check the reported position.";
  });
  // Only locally parsed chat and microphone requests share this runner, outside
  // the generic agent command interface or to provider tool proposals.
  useImperativeHandle<ArmRunner,ArmRunner>(props.voiceArm,()=>async(request,signal,background,source)=>{
    const sidesNeeded=sides.filter(s=>request.side==="both"||s===request.side);
    if(signal.aborted || (!background && (document.hidden || !document.hasFocus())) || !canReset || !props.absolute ||
       !completePose(props.pose) || !completePose(positions) || !Number.isFinite(props.sequence) ||
       !sidesNeeded.every(available))throw Error("Check live controls and calibrated arm positions.");
    if(motion.current||press.current||heldButton.current||sending.current||props.driveBusy?.())
      throw Error("Finish the current movement first.");
    expandArms();
    const rate=request.kind==="lift"?5:8;
    const job:Motion={side:sidesNeeded[0]!,joint:"",step:rate,direction:0,reset:true,source,background};
    const epoch=props.fault;
    const pose={...props.pose};
    const stop=()=>{if(motion.current===job)cancel();};
    const active=()=>motion.current===job && !signal.aborted && current.current.fault===epoch &&
      current.current.enabled && current.current.streaming && current.current.absolute &&
      (background || (document.hasFocus() && !document.hidden)) && details.current?.open && !current.current.driveBusy?.() &&
      !document.querySelector('dialog[open],[aria-modal="true"],.tools-menu') && sidesNeeded.every(current.current.available);
    preview.current=null;motion.current=job;setRunning(job);message(describeArm(request));
    signal.addEventListener("abort",stop,{once:true});
    try{
      const readings=await returnToPose(pose,rate,()=>active()?current.current:undefined,
        async(side,joint,target,direction)=>{
          if(!active())throw Error("Arm controls changed during movement.");
          return send(side,joint,target,direction);
        },
        label=>message((source==="chat"?"Chat":"Voice")+" · "+label+" · "+rate+" units/s · Esc in Studio to stop"),request,background?motionWait:undefined);
      if(!active())throw Error("Arm movement stopped.");
      message("Arm target reached");
      return readings;
    }catch(e){
      const fault=current.current.hostFault;
      const reason=fault?armFailure(fault):signal.aborted?"Arm movement interrupted.":
        e instanceof Error?e.message.replace(/^Reset stopped/,"Arm movement stopped"):"Arm movement stopped.";
      if(motion.current===job)message(reason);
      throw Error(reason);
    }finally{
      signal.removeEventListener("abort",stop);
      stop();
    }
  });
  async function resetArms(rate=step){
    if(motion.current?.reset){cancel();return;}
    if(!canReset || !props.pose || motion.current || press.current || heldButton.current || sending.current) return;
    const job:Motion={side:"left",joint:"",step:0,direction:0,reset:true};
    const epoch=current.current.fault;
    const pose={...props.pose};
    preview.current=null;motion.current=job;setRunning(job);message("Resetting arms…");
    const active=()=>motion.current===job && current.current.fault===epoch && !document.hidden
      && details.current?.open && current.current.enabled && sides.every(current.current.available);
    try {
      await returnToPose(pose,rate,()=>active()?current.current:undefined,
        (side,joint,target,direction)=>send(side,joint,target,direction),
        label=>message("Resetting "+label+" · "+rate+" units/s · Esc to stop"));
      if(active()) {
        fill({left:"",right:""});
        message("Calibration pose reached");
      }
    } catch (error) {
      if(active()) message(error instanceof Error?error.message:"Reset stopped");
    } finally {
      if(motion.current===job)cancel();
    }
  }
  function jog(side:Side,joint:string,sign:number) {
    const begin=(button:HTMLButtonElement,key?:string)=>{
      cancel();preview.current=null;suppress.current=false;
      heldButton.current=button;heldKey.current=key;tapButton.current=null;
      press.current=setTimeout(()=>{
        suppress.current=true;
        const position=at(side,joint);
        if (position==null || !current.current.enabled || !current.current.available(side)) return;
        choose(prev=>({...prev,[side]:joint}));
        void move({side,joint,step:jogRate,direction:sign});
      },170);
    };
    // Focus can transfer to another joint before the old pointer is
    // released. An old release must neither stop its successor nor become a tap.
    const end=(button:HTMLButtonElement,aborted=false)=>{
      if(heldButton.current!==button) return false;
      heldButton.current=null;
      if(aborted) suppress.current=true;
      clearTimeout(press.current);press.current=undefined;
      if(motion.current?.target==null) cancel();
      return !suppress.current;
    };
    const abort=(e:React.SyntheticEvent<HTMLButtonElement>)=>{end(e.currentTarget,true);};
    return {
      onContextMenu:(e:React.MouseEvent)=>e.preventDefault(),
      onPointerDown:(e:React.PointerEvent<HTMLButtonElement>)=>{
        if(e.button!==0 || !e.isPrimary) return;
        // pointerdown precedes the default focus change. Let the previous
        // button's blur release its gesture before starting the new timer.
        e.currentTarget.focus({preventScroll:true});
        e.currentTarget.setPointerCapture(e.pointerId);
        begin(e.currentTarget);
      },
      onPointerUp:(e:React.PointerEvent<HTMLButtonElement>)=>{
        const r=e.currentTarget.getBoundingClientRect();
        if(heldKey.current===undefined && end(e.currentTarget,
          e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)) tapButton.current=e.currentTarget;
      },onPointerCancel:abort,onLostPointerCapture:abort,onBlur:abort,
      onKeyDown:(e:React.KeyboardEvent<HTMLButtonElement>)=>{
        if(e.key!=="Enter" && e.key!==" ")return;
        e.preventDefault(); if(!e.repeat)begin(e.currentTarget,e.key);
      },
      onKeyUp:(e:React.KeyboardEvent<HTMLButtonElement>)=>{
        if(e.key!=="Enter" && e.key!==" ")return;
        e.preventDefault();if(heldKey.current===e.key && end(e.currentTarget))e.currentTarget.click();
      },
      onClick:(e:React.MouseEvent<HTMLButtonElement>)=>{
        if(e.detail>0 && tapButton.current!==e.currentTarget) return;
        tapButton.current=null;
        if(!heldButton.current && !suppress.current){
          message("");preview.current=null;
          const position=at(side,joint);
          if (position==null) return;
          const goal=round(Math.max(low(joint),Math.min(100,position+sign*step)));
          choose(prev=>({...prev,[side]:joint}));
          void move({side,joint,step,direction:sign,target:goal},true);
        }
        suppress.current=false;
      }
    };
  }
  return <details ref={details} className={desktop?"robot-servo-controls":"robot-cloud-arms"}
    onToggle={e=>{if(!e.currentTarget.open)cancel()}}>
    <summary>Arm joints<ChevronDown size={14}/></summary>
    <div className="arm-presets">
      <JointStep value={size} change={s=>{cancel();setSize(s)}}/>
      <button key={running?.source?"voice-stop":"reset"} type="button" className="arm-reset"
        disabled={!running?.reset && (!canReset || !!running)}
        aria-label={running?.source?"Stop arm movement":running?.reset?"Stop reset":"Reset arms to calibration pose"}
        aria-pressed={!!running?.reset}
        title={running?.source?"Stop arm movement (Esc)":running?.reset?"Stop reset (Esc)":!enabled?"Start the robot and enable controls":
          !canReset?"Both arms need live calibration data":
          "Clear the arms and empty both grippers. Return in pairs at the selected step speed."}
        onKeyDown={e=>{if(e.repeat && (e.key==="Enter" || e.key===" "))e.preventDefault();}}
        onClick={()=>void resetArms()}>
        {running?.source?"Stop arm movement":running?.reset?"Stop reset":"Reset"}
      </button>
    </div>
    {note?<small className="joint-feedback" role="status">{note}</small>:feedback.note}
    <div className="arm-pair">{sides.map(side=>{
      const joint=chosen[side], value=positions?.[side+"_"+joint+".pos"], target=Number(targets[side]);
      const live=enabled && available(side) && !running?.reset;
      const active=!running?.reset && running?.side===side;
      const floor=low(joint);
      const entered=targets[side]!=="";
      const invalid=entered && (!Number.isFinite(target) || target<floor || target>100);
      const canGo=live && !running?.reset && !targeting && value!=null && entered && !invalid && Math.abs(target-value)>.05;
      const percent=(n:number)=>Math.max(0,Math.min(100,(n-floor)*100/(100-floor)))+"%";
      const adjust=(sign:number)=>{
        preview.current=null;message("");
        fill(old=>{
          const from=old[side]===""?value:Number(old[side]);
          if (from==null || !Number.isFinite(from)) return old;
          return {...old,[side]:String(round(Math.max(floor,Math.min(100,from+sign*step))))};
        });
      };
      const adjustButton=(sign:number)=><TargetStep sign={sign} adjust={()=>adjust(sign)}
        disabled={targeting || (!entered && (!live || value==null)) || !(step>=.1 && step<=100)}
        name={(sign<0?"Decrease ":"Increase ")+side+" target"}/>;
      const go=()=>{
        if (canGo && value!=null) {
          cancel();
          void move({side,joint,step:2,target,direction:Math.sign(target-value)});
        }
      };
      return <section key={side} aria-label={side==="left"?"Left arm":"Right arm"}>
        <h4>{side==="left"?"Left arm":"Right arm"}{busy(side)&&<small>In use</small>}</h4>
        <div className="arm-go">
          <div className="arm-target-head">
            <div className="arm-select">
              <select aria-label={side+" target joint"} value={joint} disabled={targeting}
                onChange={e=>{preview.current=null;message("");choose({...chosen,[side]:e.target.value});fill({...targets,[side]:""})}}>
                {joints.map(j=><option key={j} value={j}>{label(j)}</option>)}
              </select>
              <ChevronDown size={14}/>
            </div>
            <span className="arm-reading">Position <b>{value?.toFixed(2)??"—"}</b></span>
          </div>
          <div className="arm-scale" aria-hidden="true">
            <span>{floor}</span>
            <div>
              {value!=null && <i style={{left:percent(value)}}/>}
              {entered && !invalid && <em style={{left:percent(target)}}/>}
            </div>
            <span>100</span>
          </div>
          <form className="arm-entry" onSubmit={e=>{e.preventDefault();go();}} noValidate>
            <div className="arm-value">
            {adjustButton(-1)}
            <label data-invalid={invalid}>
              <span>Target</span>
              <input type="number" aria-label={side+" target position"} placeholder={value?.toFixed(2)??"—"} step="any"
                min={floor} max={100} value={targets[side]} disabled={targeting} aria-invalid={invalid}
                onKeyDown={e=>{
                  if(e.key==="Enter"){e.preventDefault();e.stopPropagation();if(!e.repeat&&!e.nativeEvent.isComposing)go();}
                }}
                onChange={e=>{preview.current=null;message("");fill({...targets,[side]:e.target.value});}}/>
            </label>
            {adjustButton(1)}
            </div>
            {active?<button className="arm-stop" type="button" onClick={cancel}><Square size={11} fill="currentColor"/> Stop</button>:
              <button type="submit" aria-label={"Go to "+side+" "+joint}
                disabled={!canGo}>Go <ArrowRight size={15}/></button>}
          </form>
          {invalid && <small role="alert">Choose {floor} to 100</small>}
        </div>
        <small className="arm-jog-hint">Grippers + opens / − closes · Tap to step, hold to jog at {step>=.1 && step<=100?jogRate:"—"} units/s{!stream && step>50 && step<=100?" · Restart for full speed":""}</small>
        {joints.map(j=>{
          const position=positions?.[side+"_"+j+".pos"];
          return <div key={j} data-selected={joint===j} className={desktop?"robot-servo-row":"robot-joint-row"}>
            <span>{label(j)}</span><strong>{position?.toFixed(2)??"—"}</strong>
            {[-1,1].map(sign=><button type="button" key={sign} title="Tap to step · Hold to jog" aria-label={(sign<0?"Decrease ":"Increase ")+side+" "+j}
              disabled={!live || position==null || !(step>=0.1 && step<=100)}
              data-jogging={active && running?.target==null && running?.joint===j && running.direction===sign}
              {...jog(side,j,sign)}>{sign<0?<Minus size={15}/>:<Plus size={15}/>}</button>)}
          </div>;
        })}
      </section>;
    })}</div>
  </details>;
}

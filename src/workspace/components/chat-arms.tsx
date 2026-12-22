"use client";
import {useEffect,useLayoutEffect,useRef,useState} from "react";
import {describeArm,liftQuestion,liftReply,parseArm,unspecifiedLift,type ArmRequest,type ArmReading} from "../lib/voice-arms";
import {traceMessage} from "./chat-activity";
import type {useRobotWorkspace} from "../hooks/use-robot-workspace";

type Workspace=ReturnType<typeof useRobotWorkspace>;
type Review={request:ArmRequest;until:number;session:string};
type Question={units:number;until:number;session:string;messages:number};
const model="Studio · Arm control";
const rounded=(value:number)=>Number(value.toFixed(2));
function outcome(request:ArmRequest,readings:ArmReading[]){
  if(request.kind!=="lift")return "Arm target confirmed by joint feedback.";
  return readings.map(r=>{
    const right=r.joint==="right_shoulder_lift";
    const change=r.after-r.before;
    return (right?"Right":"Left")+" arm "+(change>0?"raised":"lowered")+" by "+rounded(Math.abs(change))+
      " units. Shoulder reading changed from "+rounded(r.before)+" to "+rounded(r.after)+".";
  }).join(" ");
}

export function useChatArms(w:Workspace,scope:string,blocked:()=>string){
  const chat=w.chatId;
  const session=JSON.stringify([scope,chat,w.runtime.connection?.transportEpoch]);
  const [review,setReview]=useState<Review|null>(null);
  const [running,setRunning]=useState(false);
  const current=useRef<AbortController|null>(null);
  const question=useRef<Question|null>(null);
  const last=useRef<{session:string;text:string}|null>(null);
  const pending=review?.session===session?review:null;
  function reply(text:string){
    if(chat)w.appendMessages(chat,[{role:"assistant",model,text}]);
  }
  function remember(text:string){last.current={session,text};return text;}
  useLayoutEffect(()=>()=>{
    question.current=null;
    last.current=null;
    current.current?.abort();
  },[session]);
  useEffect(()=>{
    if(!review)return;
    const cancel=()=>setReview(null);
    const timer=setTimeout(cancel,review.session===session?Math.max(0,review.until-Date.now()):0);
    window.addEventListener("blur",cancel);
    document.addEventListener("visibilitychange",cancel);
    return ()=>{
      clearTimeout(timer);
      window.removeEventListener("blur",cancel);
      document.removeEventListener("visibilitychange",cancel);
    };
  },[review,session]);

  // Both entry points use calibrated, feedback-limited waypoints. Only a
  // spoken command can use the background Voice arms grant.
  async function run(request:ArmRequest,signal:AbortSignal,source:"chat"|"voice",automatic:boolean){
    const runner=w.studio.voiceArm.current;
    if(!runner||!chat||signal.aborted)throw Error("Open Arm joints and check live controls.");
    const args={source,request,approval:automatic?"session":"once"};
    w.appendMessages(chat,[traceMessage({name:"step_robot_joint",result:args},"Submitted")]);
    try{
      const readings=await runner(request,signal,automatic,source);
      const result=outcome(request,readings);
      w.appendMessages(chat,[traceMessage({name:"step_robot_joint",result:{...args,readings}},"Completed")]);
      return remember(result);
    }catch(e){
      const error=e instanceof Error?e.message:"Arm movement stopped.";
      w.appendMessages(chat,[traceMessage({name:"step_robot_joint",result:{...args,error}},"Cancelled")]);
      remember("I couldn’t confirm the arm reached its target. "+error);
      throw Error(error);
    }
  }
  async function approve(item:Review){
    if(item!==pending||current.current)return;
    setReview(null);
    const issue=blocked();
    if(issue||Date.now()>=item.until||!document.hasFocus()||document.hidden){
      reply(remember(issue||"Arm approval expired. Please ask again."));
      return;
    }
    const controller=new AbortController();
    current.current=controller;
    setRunning(true);
    try{reply(await run(item.request,controller.signal,"chat",false));}
    catch(error){reply(remember(error instanceof Error?error.message:"Arm movement stopped."));}
    finally{current.current=null;setRunning(false);}
  }
  function cancel(){
    if(current.current)current.current.abort();
    else if(pending){setReview(null);reply(remember("Arm request canceled. No movement was sent."));}
  }
  function status(){
    return current.current?"The arm move is still in progress.":pending?"No. The arm request is waiting for approval.":
        last.current?.session===session?last.current.text:"I have no confirmed arm move in this session. Reading a joint doesn’t move it.";
  }
  function handle(text:string){
    const prompt=question.current;
    question.current=null;
    if(!chat||!scope)return false;
    const heard=()=>{w.setDraft("");w.setError("");w.setDiscover(false);w.appendMessages(chat,[{role:"user",text}]);};
    if(liftQuestion(text)){
      heard();
      reply(status());
      return true;
    }
    if((pending||current.current)&&/^(?:cancel|(?:cancel|stop) arm(?: movement)?)[.!]?$/i.test(text)){
      heard();cancel();return true;
    }
    if(pending&&/^execute arm[.!]?$/i.test(text)){heard();void approve(pending);return true;}
    if(current.current)return false;
    setReview(null);
    const followUp=prompt&&prompt.session===session&&prompt.until>Date.now()&&prompt.messages===w.chat?.messages.length
      ?liftReply(text,prompt.units):null;
    const request=followUp||parseArm(text);
    const units=!request&&unspecifiedLift(text);
    if(!request&&!units)return false;
    heard();
    if(!request && units){
      remember("I asked which arm to move. I haven’t sent a movement.");
      question.current={session,units,until:Date.now()+30000,messages:(w.chat?.messages.length??0)+2};
      reply("Which arm should I "+(units>0?"raise":"lower")+", left, right, or both? I’ll use "+Math.abs(units)+" units unless you specify another amount.");
      return true;
    }
    if(!request)return false;
    if(!w.runtime.fresh||w.runtime.snapshot?.robotId!==w.selected||!w.runtime.connection?.linkEpoch){
      reply(remember("I didn’t move. Wait for fresh robot feedback and ask again."));return true;
    }
    if(w.studio.follow){reply(remember("Close Follow before moving the arms."));return true;}
    const opened=w.studioCommand.current({robot_id:w.selected!,action:"open_arms"});
    if("error" in opened){reply(remember(String(opened.error)));return true;}
    setReview({session,request,until:Date.now()+30000});
    remember("I don’t have a confirmed move for that request.");
    reply(describeArm(request)+". Select Allow once or type “execute arm” within 30 seconds.");
    return true;
  }
  const panel=running?<div className="studio-agent-review" role="group" aria-label="Active arm move">
    <span>Moving arm · Checking joint feedback</span>
    <button type="button" onClick={cancel}>Stop</button>
  </div>:pending?<div className="studio-agent-review" role="group" aria-label="Review arm move">
    <span><strong>{describeArm(pending.request)}</strong><small>{w.active?.name} · {w.active?.ipAddress} · Check arm clearance</small></span>
    <button type="button" onClick={cancel}>Cancel</button>
    <button type="button" onClick={()=>void approve(pending)}>Allow once</button>
  </div>:null;
  return {handle,panel,run,running,status};
}

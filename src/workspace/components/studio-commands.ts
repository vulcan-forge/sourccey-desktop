import {useLayoutEffect, useRef} from "react";
import type {ArmPlan} from "./arm-panel";
import type {useStudioTabs} from "./studio-tabs";
import {cameraKeys} from "./station-overview";

export type StudioRequest = Partial<ArmPlan> & {
  robot_id:string; action:string; panel?:string; camera?:string;
  speed?:string; range?:number; title?:string;
};
export type StudioReply = {error:string} | {status:string; [key:string]:unknown};
export type ArmHandler = (request:StudioRequest)=>StudioReply;
export type SpeedControl = {
  startMove:(direction:string,speed:number,deadline:number,background?:boolean)=>{active:()=>boolean;release:()=>void;pulse:()=>void}|undefined;
  enabled:boolean; level:number; select:(level:number)=>void};
const speeds=["slow","medium","fast"];

// A transport subscribes once. Each command runs synchronously against the
// latest committed selection and mounted controls, never a queued render.
export function useStudioCommands(studio:ReturnType<typeof useStudioTabs>, robot:string|null, view:string,
  visible:boolean, camera:string, setCamera:(name:string)=>void, clearLogs:()=>void,
  snapshot:()=>Record<string,unknown>) {
  const handler=useRef<ArmHandler>(()=>({error:"Studio is not ready."}));
  useLayoutEffect(()=>{
    handler.current=(args)=>{
      if (!robot || args.robot_id!==robot) return {error:"Select this connected robot in Studio first."};
      const {action}=args;
      const arms=studio.armAgent.current;
      const drive=studio.speedControl.current;
      if (action==="inspect") return {
        ...(visible && view==="drive" && studio.followStatus.current && Date.now()-studio.followStatus.current.at<500 ? {follow:studio.followStatus.current}:{}),
        ...snapshot(),status:"ok",robot_id:robot,panel:visible?view:"chat",camera,
        controlsEnabled:!!drive?.enabled,speed:drive?speeds[drive.level]:null,range:studio.zoom?.range,
        tabs:studio.owned.map(t=>t.layout.title),arms:arms?.(args)??null
      };
      if(action==="cancel_follow"){studio.closeFollow();return {status:"closed"};}
      if (action==="cancel_arm") return arms?.(args)??{status:"idle"};
      if(document.hidden || document.querySelector('dialog[open],[aria-modal="true"]'))
        return {error:"Bring Studio to the foreground and close dialogs."};
      if(action==="follow" || action==="find_left" || action==="find_right"){
        studio.openFollow(action);return {status:"preview",motionStarted:false};
      }
      if (action==="clear_logs") { clearLogs(); return {status:"cleared"}; }
      if (action==="speed" && drive && args.speed && speeds.includes(args.speed)) {
        drive.select(speeds.indexOf(args.speed)); return {status:"updated",speed:args.speed};
      }
      if (["set_step","preview","target","reset_arms"].includes(action))
        return visible && view==="drive" && arms ? arms(args) : {error:"Use open_arms first."};
      if (action==="open_arms") {
        if (visible && view==="drive" && arms) return arms(args);
        studio.openArms();
        return {status:"requested",detail:"Check inspect for arms.open before moving."};
      }
      if (action==="panel" && args.panel && ["drive","status","settings","images","qa","calibration","chat"].includes(args.panel)) {
        studio.openPanel(args.panel);
      } else if(action==="camera" && args.camera && ["all",...cameraKeys].includes(args.camera)) {
        setCamera(args.camera); studio.openPanel("cameras");
      } else if(action==="lidar" && args.range && [1,2,6].includes(args.range)) {
        setCamera("all"); studio.showRange(args.range);
      } else if(action==="focus_tab" || action==="close_tab") {
        const tab=studio.owned.find(t=>t.layout.title===args.title);
        if(!tab)return {error:"Use inspect for current tab titles."};
        if(action==="focus_tab")studio.openPanel(tab.key);
        else studio.closeTab(tab.key);
      } else return {error:"Check the action parameters and open Controls for speed."};
      return {status:"requested"};
    };
    return ()=>{handler.current=()=>({error:"Studio is closed."});};
  });
  return handler;
}

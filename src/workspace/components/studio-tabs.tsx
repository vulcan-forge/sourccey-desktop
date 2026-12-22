"use client";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, PanelsTopLeft, X } from "lucide-react";
import type {FollowMode} from "./follow-person";
import type {ArmHandler,SpeedControl} from "./studio-commands";
import { validPlan, type ArmPlan, type ArmControl } from "./arm-panel";
import { cameraKeys, HardwareStatus, motorHealth } from "./station-overview";

const buttons = ["drive","status","settings","images","qa","calibration"];
const types = ["battery","status","left_arm","right_arm","lidar","camera","activity","note","check","button"];
type Widget = {type:string; source?:string; label?:string; wide?:boolean};
type Layout = {title:string; widgets:Widget[]};
const clean = (s: unknown, max: number):s is string =>
  typeof s === "string" && !!s.trim() && s.length <= max && !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(s);

export function validLayout(value:unknown):value is Layout {
  if (!value || typeof value !== "object") return false;
  const v = value as Layout;
  if (!clean(v.title,36) || !Array.isArray(v.widgets) || !v.widgets.length || v.widgets.length>8 ||
    Object.keys(v).some(k=>!["title","widgets"].includes(k))) return false;
  return v.widgets.every(w => w && typeof w === "object" &&
    Object.keys(w).every(k=>["type","source","label","wide"].includes(k)) &&
    types.includes(w.type) && (w.wide === undefined || typeof w.wide === "boolean") &&
    (w.label === undefined ? !["note","check"].includes(w.type) : clean(w.label,150)) &&
    (w.type==="camera" ? cameraKeys.includes(w.source ?? "") :
      w.type==="button" ? buttons.includes(w.source ?? "") : w.source===undefined));
}

// Only attach UI instructions to explicit design/navigation requests.
const armIntent = /\b(?:arm|joint|gripper|shoulder|wrist|elbow)s?\b/i;
export function studioPrompt(text:string) {
  if (armIntent.test(text) || /\blidar\b/i.test(text)) return text +
    '\\n\\n[Studio UI] For an explicit arm move or step request, prepare a preview only. End with <studio>{"arm":{"side":"left","joint":"shoulder_pan","target":12,"step":1}}</studio>. Side left/right. Joint shoulder_pan, shoulder_lift, elbow_flex, wrist_flex, wrist_roll or gripper. Optional absolute target -100..100 (gripper 0..100), or delta -10..10. Optional step 0.1..100. Ask if ambiguous. No motor tools, no execution or success claims. For LiDAR zoom use <studio>{"range":2}</studio> (1, 2 or 6 metres). For a tab or navigation request follow the UI layout instructions below. Otherwise reply normally.' +
    ( /\b(tab|dashboard|widget|layout|component)\b/i.test(text) ? layoutPrompt(text).slice(text.length) : "");
  return layoutPrompt(text);
}
function layoutPrompt(text:string) {
  if (!/\b(tab|panel|dashboard|widget|layout|component|view|open|navigate|show)\w*\b/i.test(text)) return text;
  return text + '\n\n[Studio UI] Only if asked to create or update a live tab, end your reply with <studio>{"title":"Health","widgets":[{"type":"battery"},{"type":"button","source":"status"}]}</studio>. Use 1–8 widgets with type, optional label and optional wide boolean. Types: '+types.join(", ")+'. Camera requires source '+cameraKeys.join(", ")+'. Button requires source '+buttons.join(", ")+'. Note and check require label. Same title updates the tab. For navigation only, use <studio>{"open":"status"}</studio>, one of '+buttons.join(", ")+', agents, preferences or chat. No scripts or movement. Otherwise reply normally.';
}

export function useStudioTabs(robot:string|null, view:string, change:(view:string)=>void, show:(v:boolean)=>void) {
  const current = useRef(robot);
  const armAgent=useRef<ArmHandler|null>(null);
  const voiceArm=useRef<import("../lib/voice-arms").ArmRunner|null>(null);
  const [follow,setFollow]=useState<{mode:FollowMode;robot:string;id:string}>();
  const followStatus=useRef<{at:number;mode:string;people:number;selected:boolean;held:boolean;guide:string}|null>(null);
  const speedControl=useRef<SpeedControl|null>(null);
  const [expand,setExpand]=useState<{robot:string}>();
  const armControl:ArmControl = useRef(null);
  const [proposal,propose]=useState<{robot:string;plan:ArmPlan}>();
  const [zoom,setZoom]=useState<{robot:string;range:number}>();
  current.current = robot;
  const [tabs,setTabs] = useState<{robot:string; key:string; layout:Layout}[]>([]);
  const owned = tabs.filter(t=>t.robot===robot);
  const active = owned.find(t=>t.key===view);
  const install = useCallback((layout:unknown, focus=true) => {
    if (!robot || robot!==current.current || !validLayout(layout)) return false;
    const key = "studio:"+robot+":"+layout.title.trim().toLowerCase();
    setTabs(last=>[...last.filter(t=>t.robot!==robot),
      ...last.filter(t=>t.robot===robot && t.key!==key).slice(-5),{robot,key,layout}].slice(-30));
    if(focus) { change(key); show(true); }
    return true;
  }, [robot,change,show]);

  function consume(text:string, reply:string, openApp:(target:string)=>void) {
    if(!robot || current.current!==robot || studioPrompt(text)===text) return reply;
    const match = /<studio>([\s\S]{1,5000}?)<\/studio>\s*$/.exec(reply);
    if(!match) return reply;
    const prefix = reply.slice(0,match.index).trim();
    try {
      const data=JSON.parse(match[1] ?? "");
      if (data && Object.keys(data).length===1 && armIntent.test(text) && validPlan(data.arm)) {
        const plan:ArmPlan=data.arm;
        propose({robot,plan});change("drive");show(true);
        const value=plan.target ?? plan.delta;
        return "Prepared "+plan.side+" "+plan.joint.replaceAll("_"," ")+
          (value==null ? " controls." : (plan.target==null?" change by ":" to ")+value+". Review the target, then press Go or type “execute arm”.");
      }
      if (data && Object.keys(data).length===1 && /\blidar\b/i.test(text) && [1,2,6].includes(data.range)) {
        setZoom({robot,range:data.range});change("drive");show(true);
        return "LiDAR range set to "+data.range+" m.";
      }
      if (data && typeof data==="object" && Object.keys(data).length===1 &&
        [...buttons,"agents","preferences","chat"].includes(data.open)) {
        if (buttons.includes(data.open)) { change(data.open); show(true); }
        else openApp(data.open);
        return prefix || "View opened.";
      }
      if (install(data)) return prefix || "Opened "+data.title+".";
    } catch { /* Invalid layouts are never rendered. */ }
    return "Studio couldn’t display that layout. Try a simpler tab.";
  }
  function remove() {
    setTabs(list=>list.filter(t=>t.key!==view));
    change("status");
  }
  function openPanel(panel:string) {
    if(panel!=="chat") change(panel);
    show(panel!=="chat");
  }
  return {owned,active,install,consume,remove,change,armControl,armAgent,voiceArm,speedControl,openPanel,
    follow:robot && follow?.robot===robot?follow:undefined,followStatus,
    openFollow(mode:FollowMode){
      if(robot && robot===current.current){
        setFollow({mode,robot,id:crypto.randomUUID()});openPanel("drive");
      }
    },
    closeFollow(){setFollow(undefined);},
    openArms(){if(robot){setExpand({robot});openPanel("drive");}},
    expand:expand?.robot===robot?expand:undefined,
    showRange(range:number){if(robot){setZoom({robot,range});openPanel("drive");}},
    closeTab(key:string){setTabs(list=>list.filter(t=>t.key!==key));if(key===view)change("status");},
    armPlan:proposal && proposal.robot===robot ? proposal.plan : undefined,
    zoom:zoom && zoom.robot===robot ? zoom : undefined};
}

type Tabs = ReturnType<typeof useStudioTabs>;
export function StudioTabButtons({tabs}:{tabs:Tabs}) {
  return <>{tabs.owned.map(({key,layout})=><button key={key} type="button"
    aria-pressed={tabs.active?.key===key} onClick={()=>tabs.change(key)}>
    <PanelsTopLeft size={15}/>{layout.title}</button>)}</>;
}

type Sample = React.ComponentProps<typeof HardwareStatus>["telemetry"];
export function StudioTab({tabs,telemetry,fresh,camera,lidar,activity}:{
  tabs:Tabs;telemetry?:Sample;fresh:boolean;camera:(name:string)=>ReactNode;lidar:ReactNode;activity:ReactNode;
}) {
  const item = tabs.active;
  if (!item) return null;
  const data = fresh ? telemetry : undefined;
  const charge = data?.battery?.state_of_charge;
  return <section className="studio-tab" aria-label={item.layout.title}>
    <header><h3>{item.layout.title}</h3><span>Agent tab</span>
      <button type="button" aria-label="Close agent tab" onClick={tabs.remove}><X size={16}/></button></header>
    <div className="studio-widget-grid">{item.layout.widgets.map((widget,index)=>{
      const {type,label,source} = widget;
      const arm = type==="left_arm" || type==="right_arm";
      return <article key={JSON.stringify(widget)+index} data-wide={!!widget.wide || type==="status"}>
        {type==="button" ? <button type="button" onClick={()=>tabs.change(source!)}>
          {label || source}<ArrowUpRight size={15}/></button> :
        type==="check" ? <label><input type="checkbox"/>{label}</label> :
        type==="note" ? <p>{label}</p> : <>
          <h4>{label || (type==="camera"?source:type)?.replaceAll("_"," ")}</h4>
          {type==="battery" && <><strong>{typeof charge==="number" && charge>=0 && charge<=100 ? Math.round(charge)+"%" : "—"}</strong>
            {typeof data?.battery?.voltage==="number" && <small>{data.battery.voltage.toFixed(1)} V</small>}</>}
          {arm && motorHealth(data,type==="left_arm"?"left":"right").map(row=>
            <div className="studio-motor" key={row.name}>{row.name}<span>{row.ok===true?"Connected":row.ok===false?"Offline":"Unknown"}</span></div>)}
          {type==="camera" && <div className="studio-feed">{fresh ? camera(source!) : "Waiting for live video"}</div>}
          {type==="lidar" && lidar}
          {type==="status" && <HardwareStatus telemetry={data} fresh={fresh}/>}
          {type==="activity" && activity}
        </>}
      </article>;
    })}</div>
  </section>;
}

import {hostRejected} from "../lib/voice-arms";
import {controlQuestion,jointQuestion,nameQuestion} from "../lib/voice-intent";
import {hardwareGroups,hardwareSnapshot,robotIdentity} from "./station-overview";
import {lidarSummary} from "./manual-instruments";
import type {useRobotWorkspace} from "../hooks/use-robot-workspace";

type Workspace=ReturnType<typeof useRobotWorkspace>;
type Device={connected:boolean|null;kind:string;actions:string[];[key:string]:unknown};
const number=(n:unknown)=>typeof n==="number" && Number.isFinite(n)?Math.round(n*10000)/10000:null;
const flag=(v:unknown)=>typeof v==="boolean"?v:null;
const vector=(value:unknown)=>Array.isArray(value) && value.length===3 && value.every(Number.isFinite)?value.map(number):null;

// One inventory per observation, using the exact same IDs and health
// predicates as Status. Never pass raw telemetry, audio or session IDs.
export function deviceInventory(runtime:Workspace["runtime"],robot:string){
  const fresh=runtime.snapshot?.robotId===robot && runtime.fresh;
  const obs=fresh?runtime.connection?.observation:undefined;
  const sample=obs?.telemetry;
  const state=obs?.state;
  const data=hardwareSnapshot(sample,fresh,state);
  const events=sample?.events as {audio_state?:Record<string,unknown>;enabled?:boolean}|undefined;
  const audio=events?.audio_state;
  const imu=sample?.imu as Record<string,unknown>|undefined;
  const cells=sample?.battery as Record<string,unknown>|undefined;
  const devices:Record<string,Device>={};
  for(const group of hardwareGroups(sample,fresh)){
    for(const row of group.rows){
      const {id}=row;
      const device:Device={connected:flag(row.ok),kind:id,actions:[]};
      devices[id]=device;
      if(group.label.endsWith(" arm")){
        Object.assign(device,{kind:"joint",position:number(data.positions[id+".pos"]),
          calibration:number(data.calibrationPose?.[id+".pos"]??data.calibrationPose?.[id]),
          units:"normalized",actions:["step_robot_joint","studio_controls.target"]});
      }else if(group.label==="Cameras"){
        const camera=obs?.cameras.find(c=>c.name===id);
        Object.assign(device,{kind:"camera",imageAvailable:flag(camera?.imageAvailable),actions:["get_robot_camera"]});
      }else if(id==="speaker" || id==="microphone"){
        const speaker=id==="speaker",key=speaker?"playback":"microphone";
        Object.assign(device,{enabled:flag(audio?.[key+"_enabled"]),allowed:flag(audio?.[key+"_allowed"]),
          service:flag(events?.enabled),busy:flag(audio?.[speaker?"playing":"capturing"]),
          actions:[speaker?"speak_text":"check_microphone_level"]});
        if(speaker)device.volumePercent=number(audio?.volume_percent);
      }else if(id==="imu"){
        Object.assign(device,{temperatureC:number(imu?.temperature_c),accelMps2:vector(imu?.accel_m_s2),gyroRadS:vector(imu?.gyro_rad_s)});
      }else if(id==="battery"){
        Object.assign(device,{voltage:number(data.battery?.voltage),percent:number(data.battery?.percent),currentA:number(cells?.current_a)});
      }else if(id==="lidar"){
        Object.assign(device,lidarSummary(sample?.lidar,state));
      }
    }
  }
  return {fresh,devices};
}

export function deviceContext(w:Workspace,robot:string){
  const {fresh,devices}=deviceInventory(w.runtime,robot);
  const all=Object.values(devices);
  const link=fresh?w.runtime.connection:undefined;
  const summary={robot_id:robot,identity:robotIdentity(w.active),fresh,
    hardware:{total:all.length,connected:all.filter(d=>d.connected===true).length,unknown:all.filter(d=>d.connected===null).length},
    actionsEnabled:flag(link?.hostControl?.actions_enabled),
    speed:["slow","medium","fast"][w.studio.speedControl.current?.level??1]};
  return {robotId:robot,devices,state:{...summary,
    logs:w.activity.entries.slice(0,10).map(({at,event})=>({at,event})),logSource:w.activity.source}};
}
export type DeviceContext=ReturnType<typeof deviceContext>;
export function inventorySummary(ctx:DeviceContext){
  return {...ctx.state.hardware,fresh:ctx.state.fresh,devices:Object.fromEntries(
    Object.entries(ctx.devices).map(([id,device])=>[id,device.connected]))};
}
export function audioStatus(ctx:DeviceContext){
  return {fresh:ctx.state.fresh,speaker:ctx.devices.speaker,microphone:ctx.devices.microphone};
}

// Voice gets a bounded read-only snapshot. Keep identifiers, logs, raw
// scans, media, tool definitions and calibration records out of the prompt.
export function voiceTelemetry(ctx?:DeviceContext){
  if(!ctx?.state.fresh)return {fresh:false};
  const {hardware,actionsEnabled,speed}=ctx.state;
  const devices=Object.fromEntries(Object.entries(ctx.devices).map(([id,d])=>{
    const fields:Record<string,unknown>={connected:d.connected};
    if(d.connected!==false){
      for(const key of ["position","units","voltage","percent","currentA","temperatureC","accelMps2",
        "gyroRadS","forwardMeters","displayedNearestMeters","volumePercent","enabled","imageAvailable"]){
        if(d[key]!=null)fields[key]=d[key];
      }
    }
    return [id,fields];
  }));
  return {fresh:true,hardware,actionsEnabled,speed,devices};
}

// Use the same robot and live positions as Status. A read never opens
// the controls panel or enters the command/approval flow.
export function robotAnswer(w:Workspace,text:string){
  const name=robotIdentity(w.active).name;
  if(nameQuestion(text))return {text:"My name is "+name+".",model:"Studio · Robot"};
  if(controlQuestion(text)){
    const model="Studio · Arm status";
    const link=w.runtime.connection;
    if(!link || !w.runtime.fresh || w.runtime.snapshot?.robotId!==w.selected)
      return {model,text:"I need fresh robot feedback to check the arms."};
    const host=link.hostControl;
    if(host?.actions_enabled===false)return {model,text:host.error?.startsWith("Robot rejected command")?
      hostRejected:"The robot is stopped. Use Start robot when you are ready."};
    if(!link.commandsEnabled || link.commandReady===false)return {model,text:"The control connection is unavailable."};
    const caps=link.observation?.telemetry.capabilities as {arms?:Record<string,{ready?:boolean}>}|undefined;
    const arms=(["left","right"] as const).map(side=>{
      const driver=host?.drivers?.[side];
      const state=driver && driver!=="lan"?"in use":caps?.arms?.[side]?.ready?"ready":"unavailable";
      return side+" arm "+state;
    });
    return {model,text:"The robot is accepting commands. The "+arms.join(", and the ").replaceAll(" arm "," arm is ")+"."};
  }
  const request=jointQuestion(text);
  if(!request)return;
  const {fresh,devices}=deviceInventory(w.runtime,w.selected||"");
  const sides=["left","right"];
  const selected=sides.filter(side=>request.split(" ").includes(side));
  const joints=[
    ["shoulder_pan","shoulder pan",/\bpan\b/],
    ["shoulder_lift","shoulder lift",/\blift\b/],
    ["elbow_flex","elbow",/\belbows?\b/],
    ["wrist_flex","wrist flex",/\bwrist flex\b/],
    ["wrist_roll","wrist roll",/\broll\b/],
    ["gripper","gripper",/\bgrippers?\b/],
  ] as const;
  const specific=joints.filter(([, ,match])=>match.test(request));
  const requested=specific.length?specific:joints.filter(([key])=>{
    if(/\bshoulders?\b/.test(request))return key.startsWith("shoulder");
    if(/\bwrists?\b/.test(request))return key.startsWith("wrist");
    return true;
  });
  let any=false;
  const rows=(selected.length?selected:sides).map(side=>{
    const readings=requested.map(([id,label])=>{
      const d=devices[side+"_"+id];
      if(!fresh || d?.connected===false || typeof d?.position!=="number")return label+" unavailable";
      any=true;
      return label+" "+Number(d.position.toFixed(2));
    });
    return (side==="left"?"Left":"Right")+" arm, "+readings.join(", ")+".";
  });
  return {model:"Studio · Joint positions",text:any?"In normalized units. "+rows.join(" "):"I don't have fresh readings for those joints yet."};
}

export function spokenBattery(text:string,voice=false){
  return /\bbattery\b/i.test(text) && (voice || /\b(out loud|aloud|speak|announce|verbally|read out)\b/i.test(text));
}
export function batterySpeech(w:Workspace){
  const battery=deviceInventory(w.runtime,w.selected||"").devices.battery;
  const p=battery?.percent;
  return battery?.connected===true && typeof p==="number"&&p>=0&&p<=100?
    "My battery is at "+Math.round(p)+" percent.":"I don't have a fresh battery percentage right now.";
}

export function validSpeech(text:unknown):text is string{
  return typeof text==="string" && !!text.trim() && [...text].length<=500 &&
    ![...text].some(c=>{const k=c.charCodeAt(0);return k<32 || (k>=127 && k<=159) ||
      (k>=8234 && k<=8238) || (k>=8294 && k<=8297);});
}
export type LocalDeviceCall={name:string;arguments:Record<string,unknown>};
export function deviceIntent(text:string):LocalDeviceCall|undefined{
  const say=/^(?:please\s+)?(?:say|speak)(?:\s*:\s*|\s+["“])([\s\S]*)$/i.exec(text);
  if(say){
    const phrase=text.replace(/^(?:please\s+)?(?:say|speak)\s*:?\s*/i,"").trim();
    const quoted=/^(?:"([\s\S]*)"|“([\s\S]*)”|'([\s\S]*)'|‘([\s\S]*)’)$/u.exec(phrase);
    return {name:"speak_text",arguments:{text:quoted?.slice(1).find(x=>x!==undefined)??phrase}};
  }
  const read=(name:string)=>({name,arguments:{}});
  if(/^(?:please )?(?:check|test|measure) (?:the |my |robot )?mic(?:rophone)? level[.!?]?$/i.test(text))return read("check_microphone_level");
  if(/^(?:(?:read|check|show|get) )?(?:the |robot )?audio status[.!?]?$/i.test(text))return read("get_robot_audio_status");
  if(/^(?:list|show) (?:the |my )?(?:all )?(?:22 )?(?:robot |hardware )?devices[.!?]?$/i.test(text))return read("list_robot_devices");
  return undefined;
}

"use client";
import {useLayoutEffect,useRef,useState} from "react";
import {Camera,ChevronLeft,ChevronRight,ShieldCheck,Mic,Volume2,Gamepad2} from "lucide-react";
import {voiceArmsKey} from "../lib/voice-arms";
import {voiceLimits,defaultVoiceLimit,type VoiceLimit} from "./agent-trip";
import {spokenBattery} from "./agent-devices";
import {cameraKeys} from "./station-overview";

export const speaker="speak_text";
export const microphone="check_microphone_level";
export const isAudio=(key:string)=>key===speaker || key===microphone;
const cameras=new Set(cameraKeys);
const front=cameraKeys.filter(key=>key.startsWith("front_"));
const wrists=cameraKeys.filter(key=>key.startsWith("wrist_"));
export const cameraSet=(key:string)=>key==="all"?cameraKeys:key==="front"?front:cameras.has(key)?[key]:[];
const voicePermission=(id:string)=>cameras.has(id)||id===voiceArmsKey;
const available=(key:string)=>isAudio(key)||cameras.has(key);
const foreground=()=>document.hasFocus()&&!document.hidden&&!document.querySelector('dialog[open],[aria-modal="true"]');

// Only explicit settings changes persist. A one-turn or session approval
// from a review card never widens the saved permissions.
type SavedPermissions={voiceSeconds:VoiceLimit|null;drive:boolean;chat:string[];voice:string[]};
function readSettings(key:string){
  try{
    const data=key&&JSON.parse(localStorage.getItem(key)||"null");
    // Retire the old separate switch without dropping any saved grants.
    if(Array.isArray(data?.voice))data.voice=data.voice.filter((id:unknown)=>id!=="background_voice_motion");
    if(!data || typeof data.drive!=="boolean" ||
      !(data.voiceSeconds===null||voiceLimits.includes(data.voiceSeconds)) ||
      !Array.isArray(data.chat)||!data.chat.every(available) ||
      !Array.isArray(data.voice)||!data.voice.every(voicePermission))return null;
    return data as SavedPermissions;
  }catch{return null;}
}
function permissionKey(robot:string,provider:string,model:string){
  // LAN discovery can fall back to the IP. Never give the next device
  // using that address authority over a previous device's permissions.
  return robot&&provider&&model&&!/^lan-\d+-\d+-\d+-\d+$/.test(robot)
    ?"studio.permissions.v1."+JSON.stringify([robot,provider,model]):"";
}
export function savedVoiceLimit(robot:string,provider:string,model:string){
  const key=permissionKey(robot,provider,model);
  try{
    if(!key||localStorage.getItem("studio.sessionOnly."+key)==="1")return 0;
    return readSettings(key)?.voiceSeconds??0;
  }catch{return 0;}
}
export function useSavedPermissions(robot:string,provider:string,model:string){
  const key=permissionKey(robot,provider,model);
  // Remember explicit settings by default. An opt-out survives a restart even
  // though the permissions themselves have been removed.
  const optOut="studio.sessionOnly."+key;
  const initial=()=>{
    try{
      const remember=!!key && localStorage.getItem(optOut)!=="1";
      return {key,remember,saved:remember?readSettings(key):null,error:""};
    }catch{return {key,remember:false,saved:null,error:"Storage unavailable. Permissions apply to this session only."};}
  };
  const [value,update]=useState(initial);
  // The robot and its voice scope may become available in the same
  // render. Initialize them together, before either channel reads settings.
  const current=value.key===key?value:initial();
  if(current!==value)update(current);
  function save(saved:SavedPermissions|null){
    if(!key)return;
    try{
      if(saved){
        localStorage.setItem(key,JSON.stringify(saved));
        localStorage.removeItem(optOut);
      }else{
        localStorage.setItem(optOut,"1");
        localStorage.removeItem(key);
      }
      update({key,remember:!!saved,saved,error:""});
    }catch{update({...current,error:"Could not update saved permissions on this PC."});}
  }
  const {saved}=current;
  function change(next:Partial<SavedPermissions>){
    // Never copy one-time approvals or active conversation grants into storage.
    if(current.remember)save({drive:false,voiceSeconds:null,chat:[],voice:[],...saved,...next});
  }
  return {enabled:!!key,remember:current.remember,saved,save,change,error:current.error};
}
type Preferences=ReturnType<typeof useSavedPermissions>;

export function useSessionPermissions(scope:string,preferences:Preferences,channel:"chat"|"voice"){
  const fresh=()=>({scope,keys:new Set<string>(scope?preferences.saved?.[channel]:[])});
  const [state,setState]=useState(fresh);
  const live=useRef(state);
  if(state.scope!==scope)setState(fresh());
  const keys=state.scope===scope && scope?state.keys:new Set<string>();
  useLayoutEffect(()=>{
    live.current=state;
    const expire=()=>{
      const empty={scope,keys:new Set<string>()};
      live.current=empty;
      setState(empty);
    };
    window.addEventListener("pagehide",expire);
    return ()=>{
      window.removeEventListener("pagehide",expire);
      live.current={scope:"",keys:new Set()};
    };
  },[state,scope]);
  function set(ids:string[],on:boolean,fromSettings=false){
    if(!scope || live.current!==state || !ids.every(id=>channel==="voice"?voicePermission(id):available(id)))return;
    if(preferences.remember && (fromSettings||!on)){
      const saved=new Set(preferences.saved?.[channel]||[]);
      for(const id of ids){if(on)saved.add(id);else saved.delete(id);}
      preferences.change({[channel]:[...saved]});
    }
    const next=new Set(keys);
    for(const id of ids){if(on)next.add(id);else next.delete(id);}
    live.current={scope,keys:next};
    setState(live.current);
    const granted=live.current;
    return ()=>live.current===granted;
  }
  function has(ids:string[]){return ids.length>0 && ids.every(id=>keys.has(id));}
  // The user must ask for that kind of action. For example, text in a
  // camera image cannot use a mic grant to trigger a background check.
  function begin(text:string){
    const started=performance.now();
    const spoken=spokenBattery(text)||/^(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:say|speak|announce|greet|read (?:out loud|aloud)|use (?:the |your )?speaker)\b/i.test(text);
    const level=/^(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:check|test|measure) (?:the |my |your |robot )?mic(?:rophone)? level\b/i.test(text);
    return (name:string)=>live.current===state && keys.has(name) && foreground() &&
      performance.now()-started<30000 && (name===speaker?spoken:name===microphone&&level);
  }
  return {has,set,begin,version:state,count:keys.size,active:[...keys],enabled:!!scope};
}
export type Permissions=ReturnType<typeof useSessionPermissions>;

type Props={
  preferences:Preferences; grants:Permissions; voice:Permissions; robot:string; agent:string; vision:boolean; busy:boolean;
  voiceSeconds:VoiceLimit|null; setVoiceSeconds:(s:VoiceLimit|null)=>void;
  drive:boolean; setDrive:(on:boolean)=>void;
};
export function PermissionMenu({preferences,grants,voice,robot,agent,vision,busy,drive,setDrive,voiceSeconds,setVoiceSeconds}:Props){
  const [open,show]=useState(false);
  const count=grants.count+voice.count+Number(drive)+Number(!!voiceSeconds);
  function cameraRow(label:string,ids:string[],group=false){
    const accessible=group?"All "+label.toLowerCase()+" cameras":label;
    return <tr key={label} className={group?"permission-group":undefined}>
      <th scope="row">{label}</th>
      {[voice,grants].map((source,i)=>{
        const on=source.has(ids);
        const mixed=group && !on && ids.some(id=>source.has([id]));
        const name=(i===0?"Voice · ":"Chat · ")+accessible;
        return <td key={name}><label title={name} className="permission-check">
          <input type="checkbox" aria-label={name} checked={on} disabled={busy&&!on}
            ref={element=>{if(element)element.indeterminate=mixed;}}
            onChange={e=>source.set(ids,e.target.checked,true)}/>
        </label></td>;
      })}
    </tr>;
  }
  function group(label:string,ids:string[]){
    return <tbody>
      {cameraRow(label,ids,true)}
      {ids.map(id=>cameraRow(id.replace(/^wrist_(.*)/,"$1_wrist").replaceAll("_"," ").replace(/^./,c=>c.toUpperCase()),[id]))}
    </tbody>;
  }
  const controls=[
    {label:"Speaker",note:"Speak on request",Icon:Volume2,on:grants.has([speaker]),change:(on:boolean)=>grants.set([speaker],on,true)},
    {label:"Microphone level",note:"One second, no recording saved",Icon:Mic,on:grants.has([microphone]),change:(on:boolean)=>grants.set([microphone],on,true)},
    {label:"Timed drives",note:"Typed chat · Studio in focus",Icon:Gamepad2,on:drive,change:setDrive},
    {label:"Voice arms",note:"Anyone nearby · Raise or lower up to 5 units",Icon:Gamepad2,on:voice.has([voiceArmsKey]),change:(on:boolean)=>voice.set([voiceArmsKey],on,true)},
    {label:"Voice movement",note:"Anyone nearby · Timed drives",Icon:Gamepad2,on:!!voiceSeconds,change:(on:boolean)=>setVoiceSeconds(on?defaultVoiceLimit:null)}
  ];
  if(!grants.enabled)return null;
  if(!open)return <button type="button" className="permission-trigger" onClick={()=>show(true)}>
    <ShieldCheck size={16}/>Permissions <small>{count?count+" active":"Ask first"}</small><ChevronRight size={14}/>
  </button>;
  return <section className="permission-sheet" aria-label="Session permissions">
    <div className="permission-head">
      <button type="button" className="permission-back" onClick={()=>show(false)} aria-label="Back to tools"><ChevronLeft size={16}/>Permissions</button>
      <button type="button" className="permission-reset" aria-label="Reset all permissions" disabled={!count&&!preferences.saved}
        onClick={()=>{grants.set(grants.active,false);voice.set(voice.active,false);setDrive(false);setVoiceSeconds(null);preferences.save(null);}}>Reset all</button>
    </div>
    <div className="permission-target"><strong>{robot}</strong><span>{agent}</span></div>
    {preferences.enabled?<label className="robot-tools-switch permission-row remember-permissions">
      <span><ShieldCheck size={15}/><span>Remember on this PC<small>Save settings for this robot and model. Conversation approvals expire.</small></span></span>
      <input type="checkbox" role="switch" aria-label="Remember permissions on this PC" checked={preferences.remember}
        onChange={e=>preferences.save(e.target.checked?{drive,voiceSeconds,chat:grants.active,voice:voice.active}:null)}/>
    </label>:<p>Session only · No stable robot ID</p>}
    {preferences.error&&<p role="alert">{preferences.error}</p>}
    {vision && <>
      <table className="camera-access" aria-label="Camera snapshots">
        <thead><tr><th scope="col"><Camera size={14}/> Snapshots</th>
          <th scope="col">Voice</th><th scope="col" title="Typed chat">Chat</th></tr></thead>
        {group("Front",front)}
        {group("Wrist",wrists)}
      </table>
      <p>Voice camera access applies even when minimized. With Voice movement and Front left enabled, “turn until you see me” uses local camera frames to turn for up to 8 seconds and stops at the first person.</p>
    </>}
    <div className="permission-controls">
      {controls.map(({label,note,Icon,on,change})=>
        <label key={label} className="robot-tools-switch permission-row">
          <span><Icon size={15}/><span>{label}<small>{note}</small></span></span>
          <input type="checkbox" role="switch" aria-label={label} checked={on} disabled={busy&&!on}
            onChange={e=>change(e.target.checked)}/>
        </label>)}
      {voiceSeconds && <div className="voice-limit">
        <label>Auto-approve up to
          <select aria-label="Voice movement threshold" value={voiceSeconds} onChange={e=>setVoiceSeconds(Number(e.target.value) as VoiceLimit)}>
            {voiceLimits.map(n=><option key={n} value={n}>{n} seconds</option>)}
          </select>
        </label>
        <small>Your agent can interpret unfamiliar wording as a 1-second move. “Move closer” drives forward. Drives over the limit ask first. Saved Voice movement also allows named fleet moves up to 5 seconds within your limit. Use Stop or press a key in Studio to interrupt.</small>
      </div>}
    </div>
    <p>During Conversation, anyone nearby can request approved moves even when Studio is minimized. Switching apps or typing in another app won’t stop movement.</p>
    <p>Absolute arm targets, base lift and reset require approval.</p>
  </section>;
}

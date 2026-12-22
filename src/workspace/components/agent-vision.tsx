"use client";
import {useLayoutEffect,useRef,useState} from "react";
import {cameraSet,type Permissions} from "./agent-permissions";
import {cameraKeys} from "./station-overview";
import {workspaceFetch} from "../lib/transport";

const views=["all","front",...cameraKeys];
export const cameraLabel=(key:string)=>key==="all"?"All cameras":key==="front"?"Front cameras":key.replaceAll("_"," ");
export type Snapshot={camera:string;observedAt:number;missing:string[];jpegBase64:string};

export function cameraIntent(prompt:string){
  const text=prompt.toLowerCase().replace(/[_-]/g," ");
  if(/\b(?:don['’]t|do not|without|never|no)\b.{0,40}\b(?:cameras?|images?|pictures?|snapshots?|photos?|look|share|send|use|capture)\b/.test(text))return "";
  if(/\b(?:open|switch to|hide|close)\b.*\b(?:camera|cameras|view|controls)\b/.test(text))return "";
  if(/\b(?:online|connected|offline|status|working|available|availability|health|list|configure|settings|resolution|permission|bandwidth|logs?|errors?|tools?|telemetry|chat|history|traces?|model|battery|lidar)\b/.test(text))return "";
  const named=cameraKeys.filter(key=>{
    const [a,b]=key.split("_");
    return text.includes(a+" "+b)||text.includes(b+" "+a);
  });
  const visual=/\b(?:what (?:can |do |did |are )?you (?:see|seeing)|can you see|visible|look (?:at|around|through)|take (?:a |an )?(?:photo|picture|snapshot)|ahead|in front|surroundings|wearing|holding)\b/.test(text);
  const request=/\b(?:show|inspect|describe|check|compare|read|use|capture|send|look|see|view|what|where|who|how many|anything)\b/.test(text);
  if(named.length===1 && (request || visual))return named[0]!;
  if((visual || request) && !/\b(?:all|wrist|wrists|five)\b/.test(text) &&
    (/\bfront(?: facing)? (?:camera|cameras|view)\b/.test(text) || /\b(?:ahead|in front of you)\b/.test(text)))return "front";
  if(visual || (request && (named.length>1 || /\b(?:cameras?|pictures?|photos?|images?|snapshots?|scene)\b/.test(text))))return "all";
  return "";
}

// A session grant must never turn a command, a negation or a casual use of
// "look" into background image sharing. Only explicit visual questions qualify.
export function spokenCamera(text:string){
  const request=text.toLowerCase().replace(/[’]/g,"'").replace(/[-_]/g," ");
  if(/\b(?:don't|dont|not|never|no|without|stop|cancel|except|avoid|disable|enable|turn|move|drive|follow|lift|reset|rotate|forward|backward|start|open|close|delete|install|execute|send|share)\b/.test(request))return "";
  if(!/\b(?:cameras?|photos?|images?|pictures?|snapshots?|what (?:can |do |are )?you (?:see|seeing)|can you see|in front of you|look around|surroundings)\b/.test(request))return "";
  return cameraIntent(request);
}

async function frame(robot:string,camera:string,signal:AbortSignal){
  const res=await workspaceFetch("/api/robots/tool",{method:"POST",signal,headers:{"Content-Type":"application/json","x-vulcan-request":"1"},
    body:JSON.stringify({name:"get_robot_camera",arguments:{robot_id:robot,camera}})});
  const data=await res.json();
  const at=data.observedAt<1e11?data.observedAt*1000:data.observedAt;
  if(!res.ok || data.camera!==camera || (data.robotId && data.robotId!==robot) ||
    !Number.isFinite(at) || Math.abs(Date.now()-at)>2000 || typeof data.jpegBase64!=="string" || data.jpegBase64.length>1_400_000)
    throw Error("No current frame");
  const bytes=Uint8Array.from(atob(data.jpegBase64),c=>c.charCodeAt(0));
  const bitmap=await createImageBitmap(new Blob([bytes],{type:"image/jpeg"}));
  return {bitmap,at};
}

export async function capture(robot:string,camera:string,keys=cameraSet(camera)):Promise<Snapshot>{
  if(!keys.length || keys.some(key=>!cameraSet(camera).includes(key)))throw Error("Unknown camera.");
  const signal=AbortSignal.timeout(2500);
  const frames=await Promise.all(keys.map(key=>frame(robot,key,signal).catch(()=>null)));
  try{
    const canvas=document.createElement("canvas");
    const grid=keys.length>1;
    const width=grid?400:896, height=grid?300:672;
    canvas.width=grid?width*3:width;
    canvas.height=height*Math.ceil(keys.length/3);
    const ctx=canvas.getContext("2d");
    if(!ctx)throw Error("Camera preview unavailable.");
    ctx.fillStyle="#10151c";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    const missing=cameraSet(camera).filter(key=>!keys.includes(key));
    const times:number[]=[];
    frames.forEach((item,i)=>{
      const x=i%3*width,y=Math.floor(i/3)*height;
      if(item && Math.abs(Date.now()-item.at)<=2000){
        times.push(item.at);
        const {bitmap}=item;
        const scale=Math.min(width/bitmap.width,(height-30)/bitmap.height);
        const w=scale*bitmap.width,h=scale*bitmap.height;
        ctx.drawImage(bitmap,x+(width-w)/2,y+(height-30-h)/2,w,h);
      }else missing.push(keys[i]!);
      ctx.fillStyle="#fff";
      ctx.font="18px sans-serif";
      ctx.fillText(cameraLabel(keys[i]!)+(missing.includes(keys[i]!)?" · unavailable":""),x+12,y+height-9);
    });
    if(!times.length)throw Error("No fresh camera images. Check Live view and retry.");
    for(const quality of [.86,.72,.55,.4,.28]){
      const jpegBase64=canvas.toDataURL("image/jpeg",quality).split(",")[1];
      if(jpegBase64 && jpegBase64.length<=160000)return {camera,missing,observedAt:Math.min(...times),jpegBase64};
    }
    throw Error("Snapshot too large. Choose a single camera.");
  }finally{frames.forEach(item=>item?.bitmap.close());}
}

type Request={scope:string;text:string;camera:string;chat:string;draft:string};
export function useAgentVision(robot:string,provider:string,agent:string,scope:string,chat:string,draft:string,grants:Permissions,robotLabel:string){
  const [pick,setPick]=useState({scope:"",key:""});
  const [pending,setPending]=useState<Request|null>(null);
  const [busy,setBusy]=useState(false);
  const [dismissed,dismiss]=useState("");
  const active=useRef(false);
  const captureScope=useRef({valid:true});
  useLayoutEffect(()=>{
    const token={valid:true};
    captureScope.current=token;
    return ()=>{token.valid=false;};
  },[scope,chat,draft,grants.version]);
  // Invalidate previous choices before a changed selection can render.
  if(pick.key && pick.scope!==scope)setPick({scope:"",key:""});
  if(pending && (pending.scope!==scope || pending.chat!==chat || pending.draft!==draft))setPending(null);
  const sharing=cameraKeys.some(key=>grants.has([key]));
  const selected=pick.scope===scope?pick.key:"";
  const supported=["codex","claude","claude-api","local"].includes(provider);
  // Preview only. Neither the camera nor the provider is contacted by typing.
  const preview=scope && supported && draft.trim() ? selected || cameraIntent(draft) : "";
  const previewId=preview?JSON.stringify([scope,chat,preview,draft]):"";
  if(dismissed && dismissed!==previewId)dismiss("");
  const current=pending && scope && pending.scope===scope && pending.chat===chat && pending.draft===draft?pending:
    preview && dismissed!==previewId && !grants.has(cameraSet(preview))?
      {scope,chat,draft,text:draft.trim(),camera:preview}:null;
  const request=(text:string,camera:string,replyChat?:string)=>setPending({text,camera,scope,chat:replyChat??chat,draft:replyChat?"":draft});
  async function prepare(text:string,camera:string,confirm?:"once"|"session"){
    if(!scope || !views.includes(camera) || active.current)return;
    if(confirm && (!current || current.camera!==camera || current.text!==text))return;
    if(!supported)throw Error("This connector is text-only. Choose Codex, Claude Code or a local vision model.");
    const ids=cameraSet(camera);
    if(!grants.has(ids) && !confirm){request(text,camera);return;}
    if(!document.hasFocus() || document.hidden)throw Error("Bring Studio to the foreground to share images.");
    setPending(null);
    const token=captureScope.current;
    active.current=true;
    setBusy(true);
    try{
      const image=await capture(robot,camera);
      if(!token.valid || document.hidden || !document.hasFocus())throw Error("Selection changed. Snapshot discarded.");
      if(confirm==="session")grants.set(ids,true);
      setPick({scope:"",key:""});
      return image;
    }finally{setBusy(false);active.current=false;}
  }
  const picker=scope && supported && <div className="vision-picker">
    <label>Next image<select aria-label="Next image" disabled={busy} value={selected}
      onChange={e=>{setPending(null);setPick({scope,key:e.target.value});}}>
      <option value="">Ask in chat</option>
      {views.map(key=><option key={key} value={key}>{cameraLabel(key)}</option>)}
    </select></label>
    {sharing && <button type="button" onClick={()=>{grants.set(cameraKeys,false);setPending(null);}}>Stop sharing images</button>}
  </div>;
  function panel(send:(text:string,camera:string,choice:"once"|"session")=>void){
    if(busy)return <div className="vision-review" role="status">Getting fresh images…</div>;
    if(!current)return null;
    const allowed=grants.has(cameraSet(current.camera));
    return <section className="vision-review" aria-label="Camera permission">
      <strong>Share {cameraLabel(current.camera)} with {agent}?</strong>
      <small>{robotLabel} · Approving sends this question and a snapshot. {allowed?"One new snapshot.":current.camera==="all"?"All five cameras for this chat.":current.camera==="front"?"Three front cameras for this chat.":"Only this camera for this chat."} Images stay out of saved history.</small>
      <div><button type="button" onClick={()=>{dismiss(previewId);setPending(null);}}>Cancel</button>
        {!allowed && <button type="button" onClick={()=>send(current.text,current.camera,"session")}>Allow this session</button>}
        <button type="button" onClick={()=>send(current.text,current.camera,"once")}>{allowed?"Share & ask":"Allow once"}</button></div>
    </section>;
  }
  return {prepare,request,selected,panel,picker,busy,supported,requested:!!pending};
}

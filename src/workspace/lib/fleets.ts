import {movementRequest,voiceMove} from "./voice-drive";
import {robotTool,type RobotSnapshot} from "./robot-runtime";
import {motionWait} from "./voice-motion";

export type Member={id:string;label:string};
export type Fleet={name:string;members:Member[]};
export type FleetMove={direction:string;duration_ms:number};
export const fleetKey="studio.fleets.v1";
export const fleetDirections=["forward","backward","left","right","turn_left","turn_right"];
export const fleetName=/^[a-z][a-z0-9]*(?: [a-z0-9]+)*$/i;
export function readFleets(raw:string|null):Fleet[]{
  try{
    const rows=JSON.parse(raw||"[]");
    const seen=new Set<string>();
    if(!Array.isArray(rows))return [];
    for(const f of rows){
      if(typeof f.name!=="string" || !fleetName.test(f.name) || f.name.length>32 || seen.has(f.name.toLowerCase()) ||
        !Array.isArray(f.members) || f.members.length<2 ||
        f.members.some((m:Member)=>typeof m.id!=="string"||!m.id||typeof m.label!=="string") ||
        new Set(f.members.map((m:Member)=>m.id)).size!==f.members.length)return [];
      seen.add(f.name.toLowerCase());
    }
    return rows;
  }catch{return [];}
}

export type FleetRequest={fleet:Fleet;action:"move"|"stop"|"status";move?:FleetMove};
export function fleetRequest(text:string,rows:Fleet[]):FleetRequest|string|null{
  if(!/\bfleets?\b/i.test(text)){
    if(/\b(?:all|both|every) (?:the |my )?robots?\b/i.test(text))return "Please address a saved fleet by name.";
    return null;
  }
  const q=movementRequest(text);
  const matches=rows.flatMap(fleet=>{
    const name=fleet.name.toLowerCase();
    const prefix=q.startsWith(name+" fleet")?name+" fleet":"fleet "+name;
    if(!q.startsWith(prefix)||!/^([,.:!]?\s|$)/.test(q.slice(prefix.length)))return [];
    const command=q.slice(prefix.length).replace(/^[,.:!]?\s+/,"");
    if(command==="stop" || command==="status")return [{fleet,action:command} as FleetRequest];
    const body=movementRequest(command);
    if(!/^(?:turn|move|rotate|drive|go) /.test(body) || !/\b(?:seconds?|secs?|milliseconds?|ms|s)$/.test(body))return [];
    const move=voiceMove(body,0);
    if(!move||!fleetDirections.includes(move.direction)||move.duration_ms>5000)return [];
    return [{fleet,action:"move",move:{direction:move.direction,duration_ms:move.duration_ms}} as FleetRequest];
  });
  if(matches.length===1)return matches[0]!;
  return "Name one saved fleet and one timed move up to five seconds. Try Fleet Alpha, turn left for two seconds.";
}

type Tool=(id:string,name:string,args:Record<string,unknown>)=>Promise<unknown>;
type Driver={tool:Tool;wait:(ms:number)=>Promise<void>;now:()=>number};
const native:Driver={tool:robotTool,wait:motionWait,now:()=>performance.now()};
const issue=(m:Member,reason:string)=>Error(m.label+" "+reason);
export async function stopFleet(fleet:Fleet,tool:Tool=robotTool){
  const results=await Promise.all(fleet.members.map(async m=>{
    try{
      const ack=await tool(m.id,"stop_robot",{}) as {status:string};
      if(ack.status==="stop_sent")return "";
    }catch{/* Still attempt every member. */}
    return m.label;
  }));
  const failed=results.filter(Boolean);
  return failed.length?"Stop unconfirmed for "+failed.join(", ")+". Check each robot.":"Stop sent to all "+results.length+" robots. Check that they stopped.";
}

// The bridge retains at most 64 controllers per link. Reuse our per-robot
// identity and keep sequences increasing across separate fleet operations.
const identities=new Map<string,string>();
let serial=0;
// One command per robot, with a shared deadline and a separate controller
// sequence on each robot. No retries, catch-up moves or partial-fleet starts.
export async function driveFleet(fleet:Fleet,move:FleetMove,signal:AbortSignal,check:()=>string,
  driver:Driver=native):Promise<string>{
  const {members}=fleet;
  const {now,tool,wait}=driver;
  if(!fleetDirections.includes(move.direction)||!Number.isInteger(move.duration_ms)||move.duration_ms<100||
    move.duration_ms>5000||members.length<2||new Set(members.map(m=>m.id)).size!==members.length)return "Invalid fleet move.";
  const controllers=members.map(m=>{
    const id=identities.get(m.id)??crypto.randomUUID();
    identities.set(m.id,id);
    return id;
  });
  let sequence=0;
  let cleanup:Promise<boolean[]>|undefined;
  function release(){
    if(sequence && !cleanup){
      const final=++serial;
      cleanup=Promise.all(members.map(async(m,i)=>{
        try{
          const ack=await tool(m.id,"release_robot",{controller_id:controllers[i],sequence:final}) as {status:string};
          return ack.status==="released"||ack.status==="sent";
        }catch{return false;}
      }));
    }
  }
  function guard(){
    const reason=signal.aborted?"Fleet move canceled.":check();
    if(reason)throw Error(reason);
  }
  const epochs=new Map<string,string>();
  async function inspect(m:Member){
    const data=await tool(m.id,"get_robot_capabilities",{joint_feedback:true})
      .catch(()=>{throw issue(m,"couldn’t be reached.");}) as RobotSnapshot;
    const c=data.connection;
    if(data.robotId!==m.id || !c || c.status!=="connected" || !c.linkEpoch || !c.ipAddress ||
      !c.commandsEnabled || c.commandReady===false || c.hostControl?.actions_enabled!==true ||
      c.observationsFresh===false || !((c.observationAgeSeconds??Infinity)<.5) || data.activeOperation ||
      c.observation?.telemetry.capabilities && (c.observation.telemetry.capabilities as {base_ready?:boolean}).base_ready===false)
      throw issue(m,"needs fresh feedback and enabled, idle drive controls.");
    if(!sequence && c.control?.active)throw issue(m,"is already moving.");
    if(epochs.has(m.id)&&epochs.get(m.id)!==c.linkEpoch)throw issue(m,"changed connections.");
    epochs.set(m.id,c.linkEpoch);
    return c.ipAddress;
  }
  signal.addEventListener("abort",release,{once:true});
  let result="";
  try{
    guard();
    const started=now();
    let end=0,last=0;
    do{
      guard();
      const addresses=await Promise.all(members.map(inspect));
      if(new Set(addresses).size!==members.length)throw Error("Two fleet members share an address.");
      await wait(12);
      guard();
      const t=now();
      if(!sequence){
        if(t-started>1500)throw Error("Fleet readiness check timed out.");
        end=t+move.duration_ms;
      }else if(t-last>=290)throw Error("Fleet feedback was delayed.");
      if(end-t<100)break;
      last=t;
      const duration_ms=Math.min(320,Math.floor(end-t));
      const seq=++serial;
      sequence=seq;
      await Promise.all(members.map(async(m,i)=>{
        const ack=await tool(m.id,"drive_robot",{...move,duration_ms,speed:.3,link_epoch:epochs.get(m.id),
          controller_id:controllers[i],sequence:seq}) as {status:string};
        if(ack.status!=="sent")throw issue(m,"did not accept the command.");
      }));
      guard();
      const left=end-now();
      if(left>0)await wait(left<=duration_ms?left:Math.min(115,left));
      guard();
    }while(now()<end);
    guard();
    result="Fleet "+fleet.name+" timed move ended for "+members.length+" robots.";
  }catch(e){
    result=e instanceof Error?e.message:"Fleet command unavailable.";
  }finally{
    signal.removeEventListener("abort",release);
    release();
  }
  if(cleanup && (await cleanup).some(ok=>!ok))return "Fleet release unconfirmed. Check each robot.";
  return result;
}

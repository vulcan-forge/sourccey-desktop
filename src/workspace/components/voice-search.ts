import {clearance,plausible,type Frame,type Person} from "./follow-person";
import {motionWait} from "../lib/voice-motion";

type Rotation="turn_left"|"turn_right";
type Step={active:()=>boolean;release:()=>void};
type Search={
  direction:Rotation;
  seconds:number;
  signal:AbortSignal;
  read:()=>Promise<Frame>;
  valid:()=>boolean;
  rotate:(direction:Rotation,deadline:number)=>Step|undefined;
};
const stale="I stopped because the camera or LiDAR stopped updating.";
const unavailable="I couldn’t use the front left camera or local person detector.";
const stopped="Person search stopped.";
const timeout="I reached the search limit without seeing a person.";

// No renewal. One fresh, empty frame can authorize at most one short rotation.
// Wait for the lease to finish before processing another image.
export async function scanForPerson(search:Search,detect:(image:Blob)=>Promise<Person[]>,wait=motionWait){
  const {signal,valid,direction}=search;
  const until=performance.now()+1000*Math.min(8,search.seconds);
  let lastAt=0,lastScan=0,lastImage:Uint8Array|undefined;
  while(!signal.aborted && valid()){
    if(performance.now()>=until)return timeout;
    const frame=await search.read();
    if(signal.aborted || !valid())return stopped;
    const stamp=frame.scan?.scan?.timestamp_ns;
    const bytes=new Uint8Array(await frame.image.arrayBuffer());
    if(!stamp || stamp<=lastScan || !(frame.at>lastAt) || !bytes.length ||
      (lastImage?.length===bytes.length && bytes.every((b,i)=>b===lastImage![i])))return stale;
    lastAt=frame.at;lastScan=stamp;lastImage=bytes;
    const people=await detect(frame.image);
    // Check Windows immediately before each possible step, including the first.
    await wait(12);
    if(signal.aborted || !valid())return stopped;
    const now=Date.now(),t=performance.now();
    const age=Math.max(now-frame.at,now-frame.scanAt);
    if(!Number.isFinite(age)||now<frame.at||now<frame.scanAt||age>340)return stale;
    if(people.length>1)return "I see more than one person. I stopped.";
    if(people.length)return plausible(people[0]!)?"I see a person. I stopped.":"I stopped because I’m unsure what I see.";
    const range=clearance(frame.scan);
    if(range===null)return "I need a fresh front LiDAR scan to turn.";
    if(range<1.4)return "I stopped because something is too close in front.";
    const duration=Math.min(180,440-age,until-t);
    if(!(duration>=100))return timeout;
    const step=search.rotate(direction,t+duration);
    if(!step)return "I couldn’t start a turn. Check the drive controls.";
    signal.addEventListener("abort",step.release,{once:true});
    try{
      await wait(duration);
      if(!step.active())return stopped;
    }finally{
      signal.removeEventListener("abort",step.release);
      step.release();
    }
  }
  return stopped;
}

// One worker per request. No images, detections or drive decisions go to chat.
export async function runPersonSearch(search:Search){
  const {signal}=search;
  if(signal.aborted || !search.valid())return stopped;
  const worker=new Worker("/vision/person-worker.js");
  let cancel:()=>void;
  const interrupted=new Promise<never>((_,reject)=>{cancel=()=>reject(Error(stopped));});
  signal.addEventListener("abort",cancel!,{once:true});
  async function receive(image?:Blob){
    const bitmap=image?await createImageBitmap(image):undefined;
    if(signal.aborted){bitmap?.close();throw Error(stopped);}
    return new Promise<Person[]>((resolve,reject)=>{
      const fail=()=>reject(Error(unavailable));
      worker.onerror=fail;
      worker.onmessageerror=fail;
      worker.onmessage=({data})=>{
        if(data?.failed)return fail();
        if(!bitmap && data?.ready===true)return resolve([]);
        if(!bitmap || !Array.isArray(data?.people))return fail();
        resolve(data.people);
      };
      if(bitmap)worker.postMessage(bitmap,[bitmap]);
    });
  }
  // Timeout only while stationary. A late worker or camera result cannot
  // enter the motor loop after cancellation.
  async function bounded<T>(job:Promise<T>,ms:number){
    let timer:number|undefined;
    const limit=new Promise<never>((_,reject)=>{timer=window.setTimeout(()=>reject(Error(unavailable)),ms);});
    try{return await Promise.race([job,interrupted,limit]);}
    finally{window.clearTimeout(timer);}
  }
  try{
    await bounded(receive(),3000);
    return await scanForPerson({...search,read:()=>bounded(search.read(),1200)},image=>bounded(receive(image),1200));
  }catch{
    return signal.aborted?stopped:unavailable;
  }finally{
    signal.removeEventListener("abort",cancel!);
    worker.terminate();
  }
}

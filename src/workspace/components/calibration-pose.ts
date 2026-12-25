import {armTargets,type ArmRequest} from "../lib/voice-arms";
// Reset is a cancellable, feedback-limited move. It never writes calibration or
// relies on a client-side table of motor limits.
type Sample = Record<string,number>;
const order = ["wrist_roll","wrist_flex","elbow_flex","shoulder_pan","shoulder_lift","gripper"];
const axes = order.flatMap(joint=>(["left","right"] as const).map(side=>({
  side,joint,key:side+"_"+joint+".pos"
})));
const tolerance=.7;
export function completePose(value?:Sample|null):value is Sample {
  return !!value && axes.every(({joint,key})=>{
    const v=value[key];
    return v!=null && Number.isFinite(v) && v>=(joint==="gripper"?0:-100) && v<=100;
  });
}
export async function returnToPose(
  pose:Sample, rate:number,
  read:()=>{positions?:Sample;pose?:Sample|null;sequence?:number}|undefined,
  send:(side:"left"|"right",joint:string,target:number,direction:number)=>Promise<boolean>,
  progress:(label:string)=>void,
  arm?:ArmRequest,
  wait:(ms:number)=>Promise<void>=ms=>new Promise(resolve=>setTimeout(resolve,ms))
) {
  if(!Number.isFinite(rate) || rate<.1 || rate>100) throw Error("Choose a valid step");
  const start=performance.now();
  let previous=read()?.sequence, sampled=start, advances=0, tick=start;
  const sample=async()=>{
    for(;;){
      const live=read(), now=performance.now();
      if (!live || !Number.isFinite(live.sequence) || now-tick>210 ||
          !completePose(live.positions) || !completePose(live.pose) ||
          axes.some(a=>live.pose![a.key]!==pose[a.key]))
        throw Error("Reset stopped · Check arm positions");
      tick=now;
      // Reject one buffered pre-click update. A repeated sample is not feedback.
      if(now-sampled>450) throw Error("Reset stopped · Waiting for feedback");
      if(live.sequence!==previous){
        // On a delayed stream require a second advancing sample again.
        // No commands while waiting. Faults or a changed link cancel read().
        advances=now-sampled>=200?1:advances+1;
        sampled=now;
        previous=live.sequence;
      }
      if(advances>=2 && now-sampled<150) return live.positions;
      await wait(12);
    }
  };
  // A loaded servo can settle just short of the exact encoder target.
  // Keep the tighter starting tolerance. Only accept residual error after
  // reaching the actual command endpoint and verifying stable feedback.
  // Reviewed chat and voice moves use the same feedback checks and waypoint pacing as reset,
  // but only the selected axes are allowed to produce motor commands.
  const origin=arm?await sample():undefined;
  const goals=arm&&origin?armTargets(arm,origin,pose):pose;
  const selected=axes.filter(axis=>Object.hasOwn(goals,axis.key));
  const settledAxes=new Set<string>();
  const within=(a:typeof axes[number], value:number)=>
    Math.abs(goals[a.key]!-value)<=(settledAxes.has(a.key)?1.25:tolerance);
  // Send one patch at a time. Stagger left/right writes so neither the
  // one-slot relay nor a motor bus receives a simultaneous pair of starts.
  const slot=34;
  // Recheck earlier joints under the final load on both arms. Allow one
  // slow trim for small settling errors only. Never retry a failed move.
  const movePairs=async(rate:number,correcting=false)=>{
    const lead=Math.min(12, Math.max(2, rate*.14));
    for(const joint of order){
      if(!selected.some(a=>a.joint===joint))continue;
      const initial=await sample();
      const pair=selected.filter(a=>a.joint===joint).map(axis=>{
        const value=initial[axis.key]!, target=goals[axis.key]!;
        return {...axis, target, sign:Math.sign(target-value), planned:value,
          best:value, moved:tick, sent:0, endpointWrites:0, settled:0, resting:value, done:within(axis,value)};
      });
      if(origin && pair.some(a=>Math.abs(origin[a.key]!-a.planned)>.7))throw Error("Position changed. Try again.");
      if(correcting && pair.some(a=>Math.abs(a.target-a.planned)>2))
        throw Error("Reset stopped · Position changed during correction");
      if(pair.every(a=>a.done)) continue;
      progress(joint.replaceAll("_"," "));
      const deadline=tick+4000+Math.max(...pair.map(a=>Math.abs(a.target-a.best)))*3000/rate;
      while(!pair.every(a=>a.done)){
        for(const a of pair){
          if(a.done) continue;
          const value=(await sample())[a.key]!, now=tick;
          const {target,sign}=a;
          const remaining=(target-value)*sign;
          const fail=(reason:string)=>Error("Reset stopped · "+a.side+" "+joint.replaceAll("_"," ")+" · "+reason);
          if(now>deadline) throw fail("Time limit");
          const near=within(a,value) && (a.planned===target || remaining<=0);
          const holding=a.endpointWrites>=2 && Math.abs(remaining)<=1.25;
          if(near || holding){
            if(!a.settled || Math.abs(value-a.resting)>.25){
              a.settled=now;
              a.resting=value;
            }
            // Both streams must have settled beyond the command lease.
            a.done=now-a.settled>=(near?120:350) && now-a.sent>=310;
            if(a.done && holding && !near) settledAxes.add(a.key);
          } else {
            if(remaining<0 || (value-a.best)*sign < -1 || (value-a.planned)*sign>1)
              throw fail("Check position");
            a.settled=0;
            if((value-a.best)*sign>.12){a.best=value;a.moved=now;}
            if(now-a.moved>=Math.max(950,300/rate)) throw fail("No progress");
            const elapsed=a.sent?now-a.sent:slot;
            // A short gap may outlive a single waypoint. Only plan from
            // confirmed progress, never replay a lapsed command or jump ahead.
            const delayed=elapsed>=200;
            if(delayed && (elapsed>=550 || Math.abs(value-a.planned)>1.25))
              throw fail("Check feedback");
            // Step is normalized units/second. Cap a delayed tick instead of
            // catching up, and never command past the endpoint or reverse it.
            const outstanding=(a.planned-value)*sign;
            const advance=Math.min(rate*Math.min(delayed?slot:75,elapsed)/1000,
              (delayed?Math.min(lead,5):lead)-outstanding,(target-a.planned)*sign);
            if(delayed && advance<=0) throw fail("Check feedback");
            if(advance>0 || (a.sent && elapsed>=105 && outstanding>0)){
              const next=advance<=0?a.planned:advance>=(target-a.planned)*sign?target:a.planned+sign*advance;
              if(!await send(a.side,joint,next,sign)) throw fail("Command unavailable");
              if(next===target) a.endpointWrites++;
              a.planned=next;
              a.sent=now;
            }
          }
          // Acknowledgement latency counts towards the cadence.
          await wait(Math.max(26,slot-(performance.now()-now)));
        }
      }
    }
  };
  const verify=async()=>{
    const last=previous;
    let data=await sample();
    while(previous===last){
      await wait(12);
      data=await sample();
    }
    return data;
  };
  await movePairs(rate);
  let final=await verify();
  const missed=()=>selected.filter(a=>!within(a,final[a.key]!));
  const drift=missed();
  if(!arm && drift.length && drift.every(a=>Math.abs(goals[a.key]!-final[a.key]!)<=2)){
    await movePairs(Math.min(rate,10),true);
    final=await verify();
  }
  const fault=missed()[0];
  if(fault) throw Error("Reset stopped · "+fault.side+" "+fault.joint.replaceAll("_"," ")+
    " at "+final[fault.key]!.toFixed(2)+" · target "+goals[fault.key]!.toFixed(2));
  if(!origin)return [];
  if(arm?.kind==="lift" && selected.some(({key})=>(goals[key]!-origin[key]!)*(final[key]!-origin[key]!)<=0))
    throw Error("Arm movement stopped · No lift progress confirmed");
  return selected.map(({key})=>({
    joint:key.replace(/\.pos$/,""),before:origin[key]!,target:goals[key]!,after:final[key]!
  }));
}

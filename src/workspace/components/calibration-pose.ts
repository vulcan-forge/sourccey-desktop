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
  pose:Sample,
  read:()=>{positions?:Sample;pose?:Sample|null;sequence?:number}|undefined,
  send:(side:"left"|"right",joint:string,target:number,direction:number)=>Promise<boolean>,
  progress:(label:string)=>void
) {
  const wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
  let sampled=performance.now(), tick=sampled, previous=read()?.sequence;
  const start=tick;
  // One newer snapshot may already be buffered before the click.
  // A second advance proves that the stream is still running.
  let advances=0;
  // Require a new encoder sample after pressing, then require continuous
  // feedback, including between joints. Never catch up after a late frame.
  const sample=async()=>{
    for(;;){
      const live=read(), now=performance.now();
      if (!live || !Number.isFinite(live.sequence) || now-tick>210 || now-start>120000 || !completePose(live.positions)
          || !completePose(live.pose) || axes.some(a=>live.pose![a.key]!==pose[a.key]))
        throw Error("Reset paused · Check connection and arm positions");
      tick=now;
      if(now-sampled>(advances<2?450:285)) throw Error("Reset paused · Waiting for feedback");
      if(live.sequence!==previous){sampled=now;previous=live.sequence;advances++;}
      // A missed observation can delay progress, never authorize more motion.
      // Wait here with no writes, including while settling between joints.
      if(advances>=2 && now-sampled<150) return live.positions;
      await wait(20);
    }
  };
  await sample();
  for(const {side,joint,key} of axes){
    const target=pose[key]!, initial=(await sample())[key]!;
    if(Math.abs(target-initial)<=tolerance) continue;
    const sign=Math.sign(target-initial);
    let best=initial, planned=initial, moved=tick, settled=0, sent=0;
    progress(side+" "+joint.replaceAll("_"," "));
    while(true){
      const position=(await sample())[key]!;
      const distance=(target-position)*sign;
      if(Math.abs(distance)<=tolerance){
        if(!settled) settled=tick;
        if(tick-settled>=360) break;
        await wait(35);
        continue;
      }
      if(settled || distance<0 || (position-best)*sign < -1 || (position-planned)*sign>1)
        throw Error("Reset paused · Check "+side+" "+joint.replaceAll("_"," "));
      if((position-best)*sign>.12){best=position;moved=tick;}
      if(tick-moved>=650) throw Error("Reset paused · No progress on "+side+" "+joint.replaceAll("_"," "));
      // At most 1 unit per 60 ms, 2 ahead of live position. Never step
      // backwards from noisy feedback or drive beyond the saved target.
      const advance=Math.min(1,2-(planned-position)*sign,(target-planned)*sign);
      // A successful send can still miss its short robot-side lease.
      // While fresh, renew the same outstanding waypoint without adding
      // distance. Never revive a lapsed stream or extend the stall timer.
      if(sent && tick-sent>=220) throw Error("Reset paused · Waiting for feedback");
      if(advance>.001 || (sent && tick-sent>=105 && (planned-position)*sign>0)){
        const next=advance<=.001?planned:advance>=(target-planned)*sign?target:planned+sign*advance;
        sent=tick;
        if(!await send(side,joint,next,sign)) throw Error("Reset paused · Check arm status");
        planned=next;
      }
      await wait(60);
    }
  }
  const final=await sample();
  if(axes.some(({key})=>Math.abs(pose[key]!-final[key]!)>tolerance))
    throw Error("Reset paused · Check final positions");
}

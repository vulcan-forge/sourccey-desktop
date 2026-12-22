import {expect,test} from "bun:test";
import {personSearch,voiceMove} from "../../src/workspace/lib/voice-drive";
import {scanForPerson} from "../../src/workspace/components/voice-search";
import type {Frame} from "../../src/workspace/components/follow-person";

test("person searches require a complete request and never parse as timed drives",()=>{
  for(const text of ["Sorsy, can you turn until you find me?", "Can you turn to face me?",
    "Rotate to the left until you see me", "Turn counterclockwise until you can spot me"]){
    expect(personSearch(text)).toBe("turn_left");
    expect(voiceMove(text,1,true)).toBeNull();
  }
  expect(personSearch("Turn right until you find me.")).toBe("turn_right");
  expect(personSearch("Rotate clockwise until you see me.")).toBe("turn_right");
  for(const text of ["Turn around", "Do not turn until you see me", "Can you see me?",
    "Turn left until you see me and follow me","He said turn until you find me","Turn right for five seconds"]){
    expect(personSearch(text)).toBeNull();
  }
  expect(voiceMove("Turn right for 5 seconds",1,true)).toEqual(voiceMove("Turn right for five seconds",1,true));
});

function frame(n:number,distance=3):Frame{
  return {at:Date.now()+n-30,scanAt:Date.now()-40,image:new Blob([String(n)]),
    scan:{healthy:true,age_s:.04,scan:{timestamp_ns:n,points:Array.from({length:80},(_,i)=>[230+i,distance])}}};
}
const person={x:.4,y:.2,w:.2,h:.4,score:.9};
function fixture(){
  let index=0,steps=0,releases=0;
  const controller=new AbortController();
  const search={direction:"turn_right" as const,seconds:5,signal:controller.signal,
    valid:()=>true,read:async()=>frame(++index),rotate:()=>{
      steps++;
      let active=true;
      return {active:()=>active,release:()=>{if(active)releases++;active=false;}};
    }};
  return {search,controller,counts:()=>[steps,releases]};
}
const wait=async()=>{};
test("seeing anyone before starting prevents motion",async()=>{
  for(const people of [[person],[person,person],[{...person,score:.51}]]){
    const {search,counts}=fixture();
    await scanForPerson(search,async()=>people,wait);
    expect(counts()).toEqual([0,0]);
  }
});
test("missing, stale or obstructed sensors never authorize a turn",async()=>{
  for(const data of [frame(1,.9),{...frame(1),at:Date.now()-600},{...frame(1),scanAt:0},
    {...frame(1),scan:{healthy:false}}]){
    const {search,counts}=fixture();
    await scanForPerson({...search,read:async()=>data},async()=>[],wait);
    expect(counts()).toEqual([0,0]);
  }
});
test("a second step needs a new JPEG, a new scan and current permission",async()=>{
  for(const fail of ["jpeg","scan","grant"]){
    const {search,counts}=fixture();
    const next=async()=>{
      const data=await search.read();
      if(fail==="jpeg")data.image=new Blob(["still"]);
      if(fail==="scan")data.scan=frame(1).scan!;
      return data;
    };
    await scanForPerson({...search,read:next,valid:()=>fail!=="grant"||counts()[0]===0},async()=>[],wait);
    expect(counts()).toEqual([1,1]);
  }
});
test("search deadline, interrupted detection and interrupted turn",async()=>{
  for(const stage of ["limit","detect","step"]){
    const {search,counts,controller}=fixture();
    await scanForPerson({...search,seconds:stage==="limit"?.05:5},async()=>{
      if(stage==="detect")controller.abort();
      return [];
    },async ms=>{
      if(ms>12){controller.abort();expect(counts()).toEqual([1,1]);}
    });
    expect(counts()).toEqual(stage==="step"?[1,1]:[0,0]);
  }
});

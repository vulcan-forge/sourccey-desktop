import {test,expect} from "bun:test";
import {driveFleet,fleetRequest,readFleets,stopFleet} from "../../src/workspace/lib/fleets";
const fleet={name:"Alpha",members:[{id:"a",label:"A"},{id:"b",label:"B"}]};
const move={direction:"turn_left",duration_ms:1000};
test("fleet names, command boundaries and persistence",()=>{
  expect(readFleets(JSON.stringify([fleet]))).toEqual([fleet]);
  expect(readFleets(JSON.stringify([fleet,fleet]))).toEqual([]);
  expect(readFleets(JSON.stringify([{...fleet,members:[fleet.members[0],fleet.members[0]]}]))).toEqual([]);
  expect(fleetRequest("Sorsy, Fleet Alpha, turn left for one second.",[fleet])).toEqual({fleet,action:"move",move});
  expect(fleetRequest("Fleet Alpha, stop!",[fleet])).toEqual({fleet,action:"stop"});
  expect(fleetRequest("Move back for a second",[fleet])).toBeNull();
  for(const text of ["Fleet Delta move left for two seconds","Fleet Alpha turn left for six seconds",
    "Fleet Alpha, move right then turn left for one second","Never tell Fleet Alpha to move left for a second",
    "Fleet Alpha raise arms","Fleet Alpha, turn until you see me","Fleet Alpha turn right"]){
    expect(typeof fleetRequest(text,[fleet])).toBe("string");
  }
});
function fixture(){
  let clock=0;
  const signals=new AbortController();
  const commands:string[]=[],releases:string[]=[];
  const config={missing:false,duplicate:false,fail:false,disconnect:false,abort:false,revoked:false};
  const tool=async(id:string,name:string,args:Record<string,unknown>)=>{
    if(name==="get_robot_capabilities")return {robotId:id,connection:{
      linkEpoch:config.disconnect && commands.length?"changed":"first",ipAddress:config.duplicate?"shared":id,
      status:"connected",commandsEnabled:true,hostControl:{actions_enabled:true},observationAgeSeconds:config.missing&&id==="b"?2:.02}};
    if(name==="release_robot")releases.push(id);
    if(name==="drive_robot"){
      commands.push(id);
      expect(args.speed).toBe(.3);
      expect(Number(args.duration_ms)).toBeLessThanOrEqual(320);
      if(config.fail&&id==="b")throw Error("Drive rejected");
    }
    return {status:"sent"};
  };
  const wait=async(ms:number)=>{clock+=ms;if(config.abort&&commands.length)signals.abort();};
  const run=()=>driveFleet(fleet,move,signals.signal,()=>config.revoked&&commands.length?"permission revoked":"",{tool,wait,now:()=>clock});
  return {run,commands,releases,config};
}
test("dispatches each step to both members and releases both",async()=>{
  const f=fixture();
  expect(await f.run()).toContain("ended for 2");
  expect(f.commands.length).toBeGreaterThan(2);
  expect(f.commands.join("")).toMatch(/^(ab)+$/);
  expect(f.releases).toEqual(["a","b"]);
});
test("one stale or aliased member blocks the whole fleet",async()=>{
  for(const key of ["missing","duplicate"] as const){
    const f=fixture();f.config[key]=true;
    await f.run();expect(f.commands).toHaveLength(0);
  }
});
test("rejection, link changes, permission loss and operator cancellation release everyone",async()=>{
  for(const key of ["fail","disconnect","revoked","abort"] as const){
    const f=fixture();f.config[key]=true;
    expect(await f.run()).not.toContain("ended for");
    expect(f.commands).toEqual(["a","b"]);
    expect(f.releases).toEqual(["a","b"]);
  }
});
test("stop still reaches remaining members after a failed stop",async()=>{
  const calls:string[]=[];
  const result=await stopFleet(fleet,async id=>{calls.push(id);if(id==="a")throw Error();return {status:"stop_sent"};});
  expect(calls).toEqual(["a","b"]);
  expect(result).toContain("unconfirmed for A");
});

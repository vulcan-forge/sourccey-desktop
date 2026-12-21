import {matchesMove} from "../../src/workspace/components/agent-trip.ts";
import {expect,test} from "bun:test";
test("Session approval requires an exact timed base command",()=>{
  const matches=(s:string,ms:number,dir="forward",speed=.9,level=1)=>matchesMove(s,{direction:dir,speed,duration_ms:ms},level);
  expect(matches("Move forward for 120 seconds please",120000)).toBe(true);
  expect(matches("please TURN   left 2.5 seconds at slow speed",2500,"turn_left",.8)).toBe(true);
  expect(matches("Drive forward for 2 hours",7200000)).toBe(true);
  expect(matches("Move forward for 1 minute",60000)).toBe(true);
  expect(!matches("Move forward for 1 m",60000)).toBe(true);
  expect(!matches("Do not move forward for 2 seconds",2000)).toBe(true);
  expect(!matches("Drive forward for 2 seconds then turn left",2000)).toBe(true);
  expect(!matches("Please move forward for 3 seconds",2000)).toBe(true);
  expect(!matches("Move forward for 1 minute",60000,"backward")).toBe(true);
  expect(!matches("Turn right for 3 seconds",3000,"right")).toBe(true);
  expect(!matches("Drive forward for 2 seconds",2000,"forward",1)).toBe(true);
  expect(!matches("Drive forward for 2 seconds",2000,"forward",.9,2)).toBe(true);
  expect(!matches("Go up for 3 seconds",3000,"up")).toBe(true);
});

import {expect,test} from "bun:test";
import {agentDriveCandidate,needsTurnDirection,turnReply,voiceMove} from "../../src/workspace/lib/voice-drive";

test("A spoken turn is a rotation, never a sideways drive",()=>{
  for(const text of [
    "Can you rotate to face speed to the left a tiny bit?",
    "and you rotate to the left.",
    "Rotate a little to the left to face me.",
    "Swivel counter-clockwise.", "Please rotate in place to your left.",
    "Can you turn to face me, to your left?"
  ])expect(voiceMove(text,1,true)).toEqual({direction:"turn_left",speed:.9,duration_ms:1000});
  expect(voiceMove("Rotate clockwise for two seconds at slow speed.",1,true))
    .toEqual({direction:"turn_right",speed:.8,duration_ms:2000});
  expect(voiceMove("Move to the left",1,true)?.direction).toBe("left");
});

test("Directionless rotation asks a question and cannot be inferred by a model",()=>{
  for(const text of [
    "Excellent. Thank you, sourcey. Now, can you turn to face me?",
    "Excellent sourcing, but you're facing away. Can you rotate over to face me?",
    "Can you rotate a tiny bit?", "Can you turn?", "Face me.", "Turn towards me.",
  ]){
    expect(needsTurnDirection(text)).toBe(true);
    expect(voiceMove(text,1,true)).toBeNull();
    expect(agentDriveCandidate(text)).toBe(false);
  }
  for(const text of ["Left","To your left please","Left a tiny bit"]){
    expect(turnReply(text)).toBe("turn left for one second");
    expect(voiceMove(text,1,true)).toBeNull();
    expect(agentDriveCandidate(text)).toBe(false);
  }
  expect(turnReply("Left for five seconds.")).toBe("turn left for five seconds");
  expect(turnReply("Right for 5 seconds.")).toBe("turn right for 5 seconds");
  expect(turnReply("Left for zero seconds")).toBeNull();
  expect(turnReply("Clockwise.")).toBe("turn right for one second");
  for(const text of ["Don't rotate left","Never turn to face me","Right and then left","Left for 30 degrees",
    "Rotate right or left", "Rotate to face speed", "Turn left 90 degrees","Whose turn is it?", "Turn on the lights"]){
    expect(turnReply(text)).toBeNull();
    expect(needsTurnDirection(text)).toBe(false);
    expect(voiceMove(text,1,true)).toBeNull();
  }
});

test("Clock directions work with the robot mic's transcribed names and as complete requests",()=>{
  for(const text of ["Sourcing. Can you turn clockwise?", "and clockwise.", "Clockwise!",
    "Sorsy, can you turn clockwise?", "Source now. Turn clock wise.", "- Sure, see, can you turn clockwise?"]){
    expect(voiceMove(text,1,true)).toEqual({direction:"turn_right",speed:.9,duration_ms:1000});
  }
  for(const text of ["Counter clockwise.", "Turn counter-clockwise", "And anti clockwise", "counter clock wise"]){
    expect(voiceMove(text,1,true)?.direction).toBe("turn_left");
    if(!text.startsWith("Turn "))expect(turnReply(text)).toBe("turn left for one second");
  }
  for(const text of ["Source now. Can you turn around here?", "- Sure, see, can you turn carquoise?"]){
    expect(voiceMove(text,1,true)).toBeNull();
    expect(needsTurnDirection(text)).toBeTrue();
  }
  for(const text of ["Don't turn clockwise", "Not clockwise", "Turn clockwise and left", "Say clockwise", ">> [INAUDIBLE] >> clockwise"])
    expect(voiceMove(text,1,true)).toBeNull();
});

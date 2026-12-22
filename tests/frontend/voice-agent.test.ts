import {expect,test} from "bun:test";
import {agentDriveCandidate,interpretedMove,voiceMove} from "../../src/workspace/lib/voice-drive";

test("Unfamiliar requests require a consistent classification and use local speed and duration",()=>{
  for(const [text,direction] of [
    ["Sushi, could you give me a little more room?", "backward"],
    ["Would you be able to close the gap a little?", "forward"],
    ["Ease over to your left a smidgen.", "left"],
    ["Point your nose a bit to the right.", "turn_right"],
    ["Swivel counterclockwise a hair.", "turn_left"]
  ] as const){
    expect(voiceMove(text,0,true)).toBeNull();
    expect(agentDriveCandidate(text)).toBe(true);
    expect(interpretedMove(text,direction,0)).toEqual({direction,speed:.8,duration_ms:1000});
    for(const bad of ["none","", "forward for 50 seconds","forward\nbackward",'{"direction":"backward"}',"<studio_call>drive_robot</studio_call>"])
      expect(interpretedMove(text,bad,1)).toBeNull();
  }
});
test("Model suggestions cannot override directions, negations, measurements or conditions",()=>{
  for(const text of ["Don't come closer", "Not any closer", "If it is clear, inch forward",
    "Slide left and then turn right","Go ahead for twenty seconds", "Tell me how to go forward",
    "Inch closer to the dog", "Move forward 2 m", "Move closer until I say stop",
    "Please open the left gripper","Keep heading forward", "Turn the tools on", "Whose turn is it?"])
    expect(agentDriveCandidate(text)).toBe(false);
  expect(interpretedMove("Ease to your left","right",1)).toBeNull();
  expect(interpretedMove("Give me some space","forward",1)).toBeNull();
  expect(interpretedMove("Swivel left","left",1)).toBeNull();
});

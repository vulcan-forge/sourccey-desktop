// @ts-nocheck
import {expect,test} from "bun:test";
import {voiceIntent,jointQuestion,nameQuestion} from "../../../src/workspace/lib/voice-intent";

test("tool questions get a Studio response without changing permissions",()=>{
  for(const text of ["Can you turn the tools on for me?", "Turn on robot tools.", "Please enable the tools", "Are your tools enabled?"])
    expect(voiceIntent(text)).toBe("tools");
});
test("telemetry questions read status without enabling anything",()=>{
  for(const text of ["Can you turn robot telemetry on", "Is telemetry live?", "Turn on the telemetry", "How do I enable telemetry?"])
    expect(voiceIntent(text)).toBe("telemetry");
  for(const text of ["What are both shoulder pan and lift positions?", "Where is my left arm?", "Read both gripper positions."])
    expect(voiceIntent(text)).toBe("chat");
  for(const text of ["Turn on telemetry and move", "Lift the left shoulder", "Read the left arm and reset it"])
    expect(voiceIntent(text)).toBe("review");
});
test("natural lead-ins preserve read-only questions and leave actions for review",()=>{
  for(const t of ["Excellent. What are your arm position values at?", "Thanks! Now what are your arm positions?", "Okay, read the left arm joint values please."]){
    expect(jointQuestion(t)).toBeTruthy();
    expect(voiceIntent(t)).toBe("chat");
  }
  for(const t of ["Move forward. What are your arm positions?", "Excellent. Move your arm", "Read both arms and reset them", "Lift the arm to 5"]){
    expect(jointQuestion(t)).toBe("");
    expect(voiceIntent(t)).toBe("review");
  }
  expect(nameQuestion("Hello, what is your name?")).toBe(true);
  expect(nameQuestion("Hi Sorsy, what is your name?")).toBe(true);
  expect(nameQuestion("Tell me your name and move forward")).toBe(false);
});
test("an ordinary turn of conversation auto-sends",()=>{
  for(const text of ["Whose turn is it?", "Now it's your turn.", "How did the story turn out?"])
    expect(voiceIntent(text)).toBe("chat");
});
test("physical turns and mixed requests stay in the draft",()=>{
  for(const text of ["Turn left", "Can you turn?", "Turn 90 degrees", "Turn around", "Turn the tools on and turn right", "Enable tools and move forward", "Turn on the camera"])
    expect(voiceIntent(text)).toBe("review");
});

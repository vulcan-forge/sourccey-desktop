import {controlQuestion,voiceIntent} from "../../src/workspace/lib/voice-intent";
import {test,expect} from "bun:test";
import {liftReply,liftQuestion,parseArm,armTargets,armReply,unspecifiedLift,armFailure,hostRejected} from "../../src/workspace/lib/voice-arms";
import {voiceMove} from "../../src/workspace/lib/voice-drive";
import {returnToPose} from "../../src/workspace/components/calibration-pose";

test("natural voice requests keep arm side, direction and size",()=>{
  expect(parseArm("Sorsy, can you lift your arms up a little bit?")).toEqual({kind:"lift",side:"both",units:3});
  expect(parseArm("Soursy, can you lift your arms a tiny bit?")).toEqual({kind:"lift",side:"both",units:2});
  expect(parseArm("Lower your right arm by five units.")).toEqual({kind:"lift",side:"right",units:-5});
  expect(parseArm("can you move your left arm gently to zero unit?")).toEqual({kind:"target",side:"left",joint:"arm",target:0});
  expect(parseArm("Set your right wrist roll to minus ten.")).toEqual({kind:"target",side:"right",joint:"wrist_roll",target:-10});
  expect(voiceMove("Thank you, sourcey. Now, can you turn it clockwise?",1,true)?.direction).toBe("turn_right");
  for(const s of ["Don't lift your arms","Lower your arm","Lift arms down","Raise arms 6 units","Raise arms then move left",
    "Open your left gripper","Move your left arm to 10","Move your right elbow to -101","What is your left arm position?",
    "Move left","Raise the lift","Raise both arms by zero","Raise your left arm and right arm"]){
    expect(parseArm(s)).toBeNull();
  }
});

const park={"left_shoulder_lift.pos":-100,"right_shoulder_lift.pos":-100};
test("matching shoulder calibration and bounds are required on both sides",()=>{
  const lift=parseArm("Raise both arms a tiny bit")!;
  expect(armTargets(lift,park,park)).toEqual({"left_shoulder_lift.pos":-98,"right_shoulder_lift.pos":-98});
  expect(()=>armTargets(lift,park,{...park,"right_shoulder_lift.pos":100})).toThrow();
  expect(()=>armTargets(lift,{"left_shoulder_lift.pos":-100},park)).toThrow();
  expect(()=>armTargets(parseArm("Lower both arms")!,park,park)).toThrow();
});

test("absolute zero moves only the five selected joints and lost feedback stops writes",async()=>{
  const pose:Record<string,number>={...park};
  for(const side of ["left","right"])for(const joint of ["wrist_roll","wrist_flex","shoulder_pan","elbow_flex","gripper"])
    pose[side+"_"+joint+".pos"]=0;
  let sequence=0;
  const positions=Object.fromEntries(Object.keys(pose).map(k=>[k,1]));
  const writes=new Set<string>();
  const read=()=>({pose,sequence:++sequence,positions:{...positions}});
  const zero=parseArm("Move your left arm to zero")!;
  await returnToPose(pose,8,read,async(side,joint,goal)=>{
    const key=side+"_"+joint+".pos";
    positions[key]=goal;writes.add(key);
    return true;
  },()=>{},zero);
  expect(writes.size).toBe(5);
  for(const [k,v] of Object.entries(positions))expect(v).toBe(k.startsWith("left_")&&!k.includes("gripper")?0:1);
  let commands=0;
  await expect(returnToPose(pose,5,()=>commands?undefined:read(),async()=>{commands++;return true;},
    ()=>{},parseArm("Lift your arms")!)).rejects.toThrow();
  expect(commands).toBe(1);
});

test("a missing arm side needs an explicit reply and retains the lift amount",()=>{
  expect(parseArm("Can you lift your arm a tiny bit?")).toBeNull();
  expect(unspecifiedLift("Can you lift your arm a tiny bit?")).toBe(2);
  expect(unspecifiedLift("Lower one arm a little bit.")).toBe(-3);
  expect(unspecifiedLift("Do not lift your arm")).toBeNull();
  expect(unspecifiedLift("Lift your arm then move left")).toBeNull();
  expect(armReply("Both of them please.")).toBe("both");
  expect(armReply("The left one, please.")).toBe("left");
  expect(armReply("Right arm.")).toBe("right");
  for(const text of ["turn right","left and right","not left","both then move","right now"])expect(armReply(text)).toBeNull();
  expect(parseArm("So, can you lift your arms a little bit?")).toEqual({kind:"lift",side:"both",units:3});
  expect(parseArm("Raise up both of your arms slightly")).toEqual({kind:"lift",side:"both",units:3});
});
test("voice diagnostics do not repeat arbitrary host text",()=>{
  expect(armFailure("Robot rejected command. Start a new control session.")).toBe(hostRejected);
  expect(armFailure("Joint input expired. Press again to move.")).toContain("timed out");
  expect(armFailure("untrusted message")).not.toContain("untrusted");
});

test("read-only control questions cannot be combined with a motor request",()=>{
  for(const phrase of ["Sorsy, why did you stop?", "Are your arms ready?", "Why didn’t you move your arms?"]){
    expect(controlQuestion(phrase)).toBe(true);
    expect(voiceIntent(phrase)).toBe("chat");
  }
  expect(controlQuestion("Are your arms ready? Move left")).toBe(false);
});

test("natural arm requests and side replies are bounded and distinct from status questions",()=>{
  const right={kind:"lift",side:"right",units:3};
  expect(unspecifiedLift("Can you lift your arm")).toBe(3);
  expect(parseArm("lets lift your right arm a few units you decide")).toEqual(right);
  expect(parseArm("Let’s raise the right arm by a few units, you choose.")).toEqual(right);
  expect(liftReply("Right arm, a few units",2)).toEqual(right);
  expect(liftReply("left", -2)).toEqual({kind:"lift",side:"left",units:-2});
  expect(liftReply("both arms, 5 units",-3)).toEqual({kind:"lift",side:"both",units:-5});
  for(const text of ["Do not lift your arm","Did you lift your arm?", "Let's lift your right arm seven units you decide",
    "Let's raise your right arm then turn left","Right arm six units","Right arm and then left","Right down two units"]){
    expect(parseArm(text)).toBeNull();
    expect(liftReply(text,3)).toBeNull();
  }
  expect(liftQuestion("Did you lift your arm?")).toBe(true);
  expect(liftQuestion("Can you lift your arm?")).toBe(false);
});

import {matchesMove,voiceMove} from "../../src/workspace/components/agent-trip.ts";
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

test("Conversation matches only a single timed base request, with no clipping",()=>{
  expect(voiceMove("Excellent. Thank you. You're a little bit close. Can you move back for about one second?",1))
    .toEqual({direction:"backward",duration_ms:1000,speed:.9});
  expect(voiceMove("Turn left for fifteen seconds at slow speed.",2))
    .toEqual({direction:"turn_left",duration_ms:15000,speed:.8});
  expect(voiceMove("Drive forward for sixty seconds.",1)?.duration_ms).toBe(60000);
  expect(voiceMove("Turn right for a minute.",1)?.duration_ms).toBe(60000);
  expect(voiceMove("Turn left for sixty-one seconds.",1)?.duration_ms).toBe(61000);
  expect(voiceMove("Go forward 1.5 minutes",1)?.duration_ms).toBe(90000);
  expect(voiceMove("Move left 500ms",2)?.direction).toBe("left");
  for(const text of ["Never move back for one second","Move forward","Go back 2 m","Turn forward 1 second",
    "Move forward 2s and turn left 1s","Move left -3s","Drive forward 0s","Move back for one second unless I say stop",
    "Say move forward for two seconds","Lift up 1s","Don't. Move back for two seconds.","Move back until I say stop"])
    expect(voiceMove(text,1)).toBeNull();
});

test("Spoken introductions and transcription fillers preserve a single timed drive",()=>{
  for(const text of [
    "Hi Soresy, can you move back one second to your little club?",
    "Please move back to one second.",
    "Move back for one second.",
    "Hey Source E, move back one second, you're a little close."
  ])expect(voiceMove(text,1)).toEqual({direction:"backward",duration_ms:1000,speed:.9});
  for(const text of [
    "Hi Soresy, don't move back one second.",
    "Move back one second to your left.",
    "Move back one second to your little club if it's clear.",
    "Can you move back one second, then turn left?",
    "Move back to one second or five seconds.",
    "Please move back to one second, no, stop.",
    "Please move back two one second."
  ])expect(voiceMove(text,1)).toBeNull();
});

test("A little voice movement means one second at the selected or stated speed",()=>{
  expect(voiceMove("SUSSI, you're a little far away. Can you move forward a little bit?",1))
    .toEqual({direction:"forward",duration_ms:1000,speed:.9});
  expect(voiceMove("Move back a bit, please.",0)).toEqual({direction:"backward",duration_ms:1000,speed:.8});
  expect(voiceMove("Turn right a little at slow speed",2)).toEqual({direction:"turn_right",duration_ms:1000,speed:.8});
  for(const text of ["Don't move forward a little bit","Move back a little if it's clear",
    "Move forward a little then turn left","Drive forward a little bit for ten seconds",
    "SUSSI, you're a little far away.","Move forward a bit more than a meter"])
    expect(voiceMove(text,1)).toBeNull();
});

test("Voice movement handles natural requests with a bounded one-second default",()=>{
  for(const text of [
    "Sorsy, you're a little far away. Can you move forward a tiny bit?",
    "Hi Sorsy, you’re a little too far away. Could you just move a tiny bit forward?",
    "Move forward", "Go forward", "Sourccey, roll forwards a touch for me, please.",
    "Please scoot forward just a little bit.", "Come forward a bit."
  ])expect(voiceMove(text,1,true)).toEqual({direction:"forward",speed:.9,duration_ms:1000});
  expect(voiceMove("Move forward",1,false)).toBeNull();
  expect(voiceMove("Back up a tiny bit!",0,true)).toEqual({direction:"backward",speed:.8,duration_ms:1000});
  expect(voiceMove("Turn to the left",1,true)?.direction).toBe("turn_left");
  expect(voiceMove("Turn slightly to the right",1,true)).toEqual({direction:"turn_right",speed:.9,duration_ms:1000});
  expect(voiceMove("Move left for 12 seconds at fast speed",1,true)).toEqual({direction:"left",speed:1,duration_ms:12000});
  for(const text of ["Go back","Sorsy, don't move forward","Don't. Move forward.", "Move a little bit forward for 12 seconds",
    "Can you move forward a tiny bit then back?", "Move forward if clear", "Move right 3 meters", "Turn 90 degrees left",
    "Say move forward","Move my left arm","Turn on the right camera","Move forward until I say stop","Move forward or left"])
    expect(voiceMove(text,1,true)).toBeNull();
});

test("Closer means one short forward move and never implies tracking",()=>{
  for(const text of [
    "Sorsy, you're a little far away. Can you move a little closer?",
    "Hi Sourccey, you are a little far away, can you move closer",
    "Please come a tiny bit nearer.", "Move closer a little bit", "Come closer!"
  ])expect(voiceMove(text,1,true)).toEqual({direction:"forward",speed:.9,duration_ms:1000});
  for(const text of ["Don't move closer", "If you're ready, move closer", "Move closer to the dog",
    "Move closer for 10 seconds", "Move closer and stop", "Come a meter closer","Move closer until I say stop"])
    expect(voiceMove(text,1,true)).toBeNull();
});

test("Distance comments and greetings combine independently with base commands",()=>{
  const directions=[
    ["Can you move closer?", "forward"],["Would you mind moving a bit nearer?", "forward"],
    ["Please roll straight ahead a little.", "forward"],["Could you reverse a tiny bit?", "backward"],
    ["Back away slightly.", "backward"],["Move a little further away.", "backward"],
    ["Slide to your left a bit.", "left"],["Sidestep right.", "right"],
    ["Turn a little to the left.", "turn_left"],["Pivot right for one second.", "turn_right"]
  ] as const;
  for(const intro of ["", "Sushi, ", "Hey Sorsy, ", "Hi Source E! ", "Sourccey, "])
    for(const context of ["", "We're a little far away. ", "you're a little far away. ", "We are too close, ", "I'm a bit too far away from you. "])
      for(const [command,direction] of directions)
        expect(voiceMove(intro+context+command,1,true)).toEqual({direction,duration_ms:1000,speed:.9});
  for(const text of ["Sushi, don't move closer.","Stop. We're a little far away. Can you move closer?",
    "Tell me how to reverse", "We are far away if you move closer", "If you can see me, move closer",
    "Slide right 2 feet", "Move toward the stairs", "Back up then pivot right", "Turn right or left",
    "Go back", "Move closer to the dog", "Move closer until I say stop", "We're too far away."])
    expect(voiceMove(text,1,true)).toBeNull();
});

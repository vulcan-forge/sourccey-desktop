import {expect,test} from "bun:test";
import {followIntent,clearance,steering,associated} from "../../src/workspace/components/follow-person";
const box={x:.4,y:.2,w:.2,h:.4,score:.95};
test("Follow requests open preview and do not become timed turns",()=>{
  expect(followIntent("Turn left until you see me, then can you follow me")).toBe("find_left");
  expect(followIntent("Follow me")).toBe("follow");
  expect(followIntent("Cancel follow")).toBe("cancel_follow");
  expect(followIntent("Do not follow me")).toBe(null);
  expect(followIntent("Turn right for 3 seconds")).toBe(null);
});
test("A single selected detection must overlap continuously",()=>{
  expect(associated(box,[{...box,x:.42}])).toBe(true);
  for(const p of [[],[box,box],[{...box,x:.58}],[{...box,score:.3}]])expect(associated(box,p)).toBe(false);
  expect(steering(box)).toBe("forward");
  expect(steering({...box,x:.2})).toBe("turn_left");
  expect(steering({...box,x:.7})).toBe("turn_right");
  expect(steering({...box,h:.7})).toBe(null);
});
test("Clearance uses raw mounted LiDAR and fails closed on sparse or old returns",()=>{
  const points=Array.from({length:80},(_,i)=>[230+i,2]);
  const scan={healthy:true,age_s:.05,scan:{timestamp_ns:1,points}};
  expect(clearance(scan)).toBe(2);
  points.push([270,.25]);
  expect(clearance(scan)).toBe(.25);
  expect(clearance({...scan,age_s:.5})).toBe(null);
  expect(clearance({...scan,healthy:false})).toBe(null);
  expect(clearance({...scan,scan:{timestamp_ns:2,points:points.slice(20)}})).toBe(null);
});

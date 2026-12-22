import type {useRobotWorkspace} from "../hooks/use-robot-workspace";
import type {Frame} from "./follow-person";
type Workspace=ReturnType<typeof useRobotWorkspace>;
import {robotTool,type RobotSnapshot} from "../lib/robot-runtime";
export async function readFrame(w:Workspace,signal:AbortSignal):Promise<Frame>{
  const id=w.selected!;
  const [camera,snapshot]=await Promise.all([
    robotTool<{jpegBase64:string;observedAt:number}>(id,"get_robot_camera",{camera:"front_left"},signal),
    robotTool<RobotSnapshot>(id,"get_robot_capabilities",{},signal)
  ]);
  const link=snapshot.connection;
  if(!link || link.status!=="connected" || link.linkEpoch!==w.runtime.connection?.linkEpoch ||
    snapshot.robotId!==id || !Number.isFinite(camera.observedAt))throw Error("Camera unavailable");
  const scan=link.observation?.telemetry.lidar as Frame["scan"];
  const age=(link.observationAgeSeconds??Infinity)+(scan?.age_s??Infinity);
  const image=new Blob([Uint8Array.from(atob(camera.jpegBase64),v=>v.charCodeAt(0))],{type:"image/jpeg"});
  return {image,at:camera.observedAt*1000,scan,scanAt:Date.now()-age*1000};
}

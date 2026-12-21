import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Usb } from "lucide-react";

type Port = {port:string; motorIds:number[]; isComplete:boolean; suggestedArm:"left"|"right"|null; probeError?:string};
type Calibration = {leftCalibrated:boolean;rightCalibrated:boolean};
export function LeaderSetup({id, blocked, left, right, setLeft, setRight, scanning, setScanning}:{
  id:string;blocked:boolean;left:string;right:string;setLeft:(value:string)=>void;setRight:(value:string)=>void;
  scanning:boolean;setScanning:(value:boolean)=>void;
}) {
  const [ports,setPorts]=useState<Port[]>();
  const [problem,setProblem]=useState("");
  const [calibration,setCalibration]=useState<Calibration>();
  const [calibrating,setCalibrating]=useState(false);
  const [review,setReview]=useState(false);
  const config={nickname:id,teleop_type:"bi_sourccey_leader"};
  const check = async () => {
    const status=await invoke<Calibration>("desktop_get_teleop_calibration_status",{config});
    setCalibration(status);
  };
  async function scan(){
    if(scanning||blocked)return;
    setScanning(true); setReview(false);setProblem("");setPorts(undefined);setLeft("");setRight("");
    try {
      const found=await invoke<Port[]>("desktop_list_serial_ports");
      setPorts(found);
      for(const side of ["left","right"] as const){
        const matches=found.filter(p=>p.suggestedArm===side && p.isComplete && !p.probeError);
        if(matches.length===1)(side==="left"?setLeft:setRight)(matches[0]!.port);
      }
      await check().catch(()=>setCalibration(undefined));
    } catch {setProblem("Could not scan ports. Check LeRobot installation and USB access.");}
    finally {setScanning(false);}
  }
  const matching=(name:string,side:string)=>ports?.some(p=>p.port===name && !p.probeError && p.suggestedArm===side && p.isComplete);
  const verified=!!left && !!right && left!==right && matching(left,"left") && matching(right,"right");
  const calibrate=async()=>{
    if(!verified||blocked||scanning)return;
    setScanning(true);setCalibrating(true);setReview(false);setProblem("");
    try {
      await invoke("desktop_auto_calibrate_teleoperator",{config:{...config,left_arm_port:left,right_arm_port:right}});
      await check();
    }catch{setProblem("Calibration was not confirmed. Check the leader connections and try again.");}
    finally{setScanning(false);setCalibrating(false);}
  };
  return <div className="leader-setup">
    <div><Usb size={16}/><strong>USB leader arms</strong>
      <button type="button" onClick={scan} disabled={blocked||scanning}>{scanning&&!calibrating?"Scanning…":ports?"Scan again":"Find teleoperator"}</button></div>
    <p>Connect both leader arms. Scanning checks motor IDs on local serial ports.</p>
    {ports && <div className="found-ports" role="status">
      {!ports.length && "No serial devices found."}
      {ports.map(p=><button type="button" key={p.port} disabled={!p.isComplete||!!p.probeError||!p.suggestedArm||scanning||blocked}
        onClick={()=>{setReview(false); (p.suggestedArm==="left"?setLeft:setRight)(p.port);}}>
        {p.port} · {p.probeError?"Unavailable":p.isComplete?p.suggestedArm+" leader":p.motorIds.length+" IDs · incomplete"}
      </button>)}
    </div>}
    {verified && <p>Both leaders detected. {calibration ? "Left " + (calibration.leftCalibrated?"calibrated":"needs calibration") + " · Right " + (calibration.rightCalibrated?"calibrated":"needs calibration") : "Calibration status unavailable."}</p>}
    {verified && !review && <button type="button" disabled={blocked||scanning} onClick={()=>setReview(true)}>{calibrating?"Calibrating…":"Calibrate leaders"}</button>}
    {review && verified && <div><p>Calibration may move the leader arms and replace their saved calibration. Clear both arms and keep hands away.</p>
      <button type="button" disabled={blocked||scanning} onClick={calibrate}>Confirm calibration</button>
      <button type="button" onClick={()=>setReview(false)}>Cancel</button></div>}
    {problem && <p role="alert">{problem}</p>}
  </div>
}

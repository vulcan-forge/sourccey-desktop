"use client";
import { DesktopConsole } from "./desktop-console";
import { Diagnostics, SectionTabs } from "./robot-sections";
import { HarnessPanel } from "../harness/panel";
import { Teleoperator } from "./teleoperator";
import { RobotRequired } from "./robot-required";
import { BackButton } from "./back-button";
import Image from "next/image";
import { useManualDrive } from "../hooks/use-manual-drive";
import { useEffect, useRef, useState } from "react";
import { Activity, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bot, Box, Camera, ChevronDown, Eye, Gauge, Minus, Pause, Play, Plus, Radio, RotateCcw, RotateCw, Settings2, Square, Unplug } from "./icons";
import type { useRobotWorkspace } from "../hooks/use-robot-workspace";
import { robotTool, type RobotEvent, type RobotConnection } from "../lib/robot-runtime";

type Workspace = ReturnType<typeof useRobotWorkspace>;
const JOINTS = ["shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"];
const label = (value: string) => value.replaceAll("_", " ").replace(/^./, c => c.toUpperCase());
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value.toFixed(2) : "—";
function navigateTabs(event: React.KeyboardEvent<HTMLDivElement>, tabs: string[], selected: string, select: (tab: string) => void) {
  if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
  event.preventDefault();
  const index=tabs.indexOf(selected);
  const next=event.key==="Home"?tabs[0]:event.key==="End"?tabs.at(-1):tabs[(index+(event.key==="ArrowRight"?1:tabs.length-1))%tabs.length];
  if (!next) return; select(next); event.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
}
function CameraFeed({ id, name, active, still=false }: { id: string; name: string; active: boolean; still?:boolean }) {
  const [frame, setFrame] = useState<{ jpegBase64: string; observedAt: number } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setFrame(null); setError("");
    if (!active) return;
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    const next = async () => {
      if (document.hidden) { timer = setTimeout(() => void next(), 1000); return; }
      try {
        const data = await robotTool<{ jpegBase64: string; observedAt: number }>(id, "get_robot_camera", { camera: name }, controller.signal);
        if (!controller.signal.aborted) { setFrame(data); setError(""); }
      } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e)); }
      finally { if (!still && !controller.signal.aborted) timer = setTimeout(() => void next(), 500); }
    };
    void next(); return () => { controller.abort(); clearTimeout(timer); };
  }, [id, name, active, still]);
  return <article className="robot-camera-tile" aria-label={`${label(name)} camera`}>
    {frame ? <Image fill unoptimized sizes="(max-width: 700px) 50vw, 480px" src={`data:image/jpeg;base64,${frame.jpegBase64}`} alt={`${label(name)} robot camera`} /> : <div className="robot-camera-placeholder"><Camera size={26} /><span>{active ? "Waiting for a frame" : "Camera paused"}</span></div>}
    <span className="robot-camera-name"><Camera size={12} />{label(name)}</span>
    <span className="robot-camera-freshness">{error ? "Feed unavailable" : !active ? "Paused" : frame ? new Date(frame.observedAt * 1000).toLocaleTimeString() : "Connecting"}</span>
  </article>;
}
function LidarView({ value, fresh }: { value: unknown; fresh: boolean }) {
  const lidar=value as { healthy?: boolean; scan?: { rotation_hz?: number; points?: unknown[] } } | undefined;
  const points=Array.isArray(lidar?.scan?.points)?lidar.scan.points.slice(0,720):[];
  return <article className="robot-lidar-view" aria-label="LiDAR observation"><header><span><Radio size={14}/>LiDAR</span><small>{fresh&&lidar?.healthy?"Live":"Last received scan"} · {points.length} returns</small></header>
    <svg viewBox="-110 -110 220 220" role="img" aria-label="Top-down LiDAR distances, front at the top, range six metres"><g className="robot-lidar-grid">{[33.33,66.66,100].map(r=><circle key={r} r={r}/>)}<path d="M-100 0H100M0-100V100"/></g><text x="4" y="-93">FRONT</text>{points.map((point,index)=>{if(!Array.isArray(point)||typeof point[0]!=="number"||typeof point[1]!=="number"||!Number.isFinite(point[0])||!Number.isFinite(point[1])||point[1]<=0||point[1]>6)return null;const angle=point[0]*Math.PI/180,distance=point[1]*100/6;return <circle key={index} className="robot-lidar-return" cx={Math.sin(angle)*distance} cy={-Math.cos(angle)*distance} r="1.25"/>;})}<path className="robot-lidar-origin" d="M0-5L4 4H-4Z"/></svg>
  </article>;
}
function History({ entries, kind }: { entries: RobotEvent[]; kind: "Actions" | "Events" }) {
  return <div className="robot-event-list" aria-label={`Robot ${kind.toLowerCase()}`}>
    {!entries.length && <p className="robot-note">No {kind.toLowerCase()} recorded for this session yet.</p>}
    {[...entries].reverse().map(entry => <details key={entry.id} className={`robot-event ${entry.status === "failed" ? "is-error" : ""}`}><summary><span>{label(entry.operation)}</span><small>{entry.status}</small><time>{new Date(entry.at).toLocaleTimeString()}</time></summary><pre>{JSON.stringify(entry.detail, null, 2)}</pre></details>)}
  </div>;
}
function Observations({ connection }: { connection: RobotConnection | null | undefined }) {
  const state = connection?.observation?.state || {};
  const telemetry=connection?.observation?.telemetry;
  const battery=telemetry?.battery as Record<string,unknown> | undefined;
  const imu=telemetry?.imu as Record<string,unknown> | undefined;
  return <div className="robot-observation-state">
    <div className="robot-state-caption"><span>All reported positions</span><span>Host units</span></div>
    {["left", "right"].map(side => <section className="robot-arm-state" key={side}><h4>{label(side)} arm</h4><dl>{JOINTS.map(joint => <div key={joint}><dt>{label(joint)}</dt><dd>{number(state[`${side}_${joint}.pos`])}</dd></div>)}</dl></section>)}
    <section className="robot-base-state"><h4>Base & lift</h4><dl>{["x.vel", "y.vel", "theta.vel", "z.pos"].map(key => <div key={key}><dt>{key}</dt><dd>{number(state[key])}</dd></div>)}</dl></section>
    <section className="robot-sensor-state"><h4>Battery & IMU</h4><dl>{[["Charge",battery?.state_of_charge,"%"],["Voltage",battery?.voltage,"V"],["Current",battery?.current_a,"A"],["IMU temperature",imu?.temperature_c,"°C"]].map(([name,value,unit])=><div key={String(name)}><dt>{String(name)}</dt><dd>{number(value)} {String(unit)}</dd></div>)}{[["accel_m_s2","Acceleration · m/s²"],["gyro_rad_s","Angular velocity · rad/s"],["mag_uT","Magnetic field · µT"]].map(([key,name])=><div key={key}><dt>{name}</dt><dd>{Array.isArray(imu?.[key!])?(imu[key!] as unknown[]).map(value=>number(value)).join(" / "):"—"}</dd></div>)}</dl></section>
    <details className="robot-raw-state"><summary>All observations & sensors</summary><pre>{JSON.stringify(connection?.observation || {}, null, 2)}</pre></details>
  </div>;
}
function LeRobotControls({ w }: { w: Workspace }) {
  const [mode, setMode] = useState("teleop");
  const [leftPort, setLeftPort] = useState(""); const [rightPort, setRightPort] = useState("");
  const [repo, setRepo] = useState(""); const [root, setRoot] = useState(""); const [episode, setEpisode] = useState("0");
  const [model, setModel] = useState(""); const [task, setTask] = useState(""); const [duration, setDuration] = useState("30");
  const [fps, setFps] = useState("30");
  const [datasets, setDatasets] = useState<{ repo_id: string; path: string; name: string; total_episodes: number }[]>([]);
  const [models, setModels] = useState<{ id: string; name: string; model_path?: string; path?: string; revision?: string }[]>([]);
  const { runtime } = w;
  const installed = runtime.snapshot?.lerobotInstalled === true;
  const active = runtime.snapshot?.activeOperation;
  const disabled = !installed || !runtime.fresh || !runtime.connection?.commandsEnabled || !!runtime.pending || !!active;
  const loadResources = async () => {
    if (!w.selected) return;
    try {
      const [data, policies] = await Promise.all([robotTool<typeof datasets>(w.selected,"list_lerobot_datasets"),robotTool<typeof models>(w.selected,"list_lerobot_models")]);
      setDatasets(data); setModels(policies);
    } catch (e) { runtime.setError(String(e)); }
  };
  useEffect(() => {
    const release = () => { if (active === "teleop" && w.selected) void robotTool(w.selected,"set_lerobot_teleop_keys",{keys:[]}).catch(() => {}); };
    window.addEventListener("blur", release); document.addEventListener("visibilitychange", release);
    return () => { release(); window.removeEventListener("blur",release); document.removeEventListener("visibilitychange",release); };
  }, [active, w.selected]);
  useEffect(() => {
    if (mode !== "policy" || !installed || !w.selected) return;
    let live = true;
    void robotTool<typeof models>(w.selected, "list_lerobot_models").then(items => { if (live) setModels(items); }).catch(() => {});
    return () => { live = false; };
  }, [mode, installed, w.selected]);
  const start = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === "teleop") void runtime.run("start_lerobot_teleop", { left_arm_port:leftPort, right_arm_port:rightPort, fps:Number(fps) });
    if (mode === "replay") void runtime.run("start_lerobot_replay", { repo_id:repo, ...(root ? {root} : {}), episode:Number(episode), fps:Number(fps) });
    if (mode === "policy") void runtime.run("start_lerobot_policy", { model_path:model, task, duration_s:Number(duration), fps:Number(fps) });
  };
  return <section className="robot-package-controls" aria-label="LeRobot controls">
    <div className="robot-operation-tabs" role="group" aria-label="LeRobot operation">{[["teleop","Teleop"],["replay","Replay"],["policy","AI policy"]].map(([id,name]) => <button key={id} aria-pressed={mode===id} onClick={()=>setMode(id!)}>{name}</button>)}</div>
    {installed&&!runtime.fresh&&<p className="robot-note">Fresh robot observations are required to start an operation.</p>}
    {installed&&runtime.fresh&&!runtime.connection?.commandsEnabled&&<p className="robot-note">The host has not advertised expiring commands and stop support. Update the robot host to enable execution.</p>}
    <form onSubmit={start}>
      <fieldset disabled={disabled}>
        {mode==="teleop" && <><label>Left leader port<input aria-label="Left leader port" value={leftPort} onChange={e=>setLeftPort(e.target.value)} placeholder="/dev/ttyACM0 or COM3" required /></label><label>Right leader port<input aria-label="Right leader port" value={rightPort} onChange={e=>setRightPort(e.target.value)} placeholder="/dev/ttyACM1 or COM4" required /></label><p className="robot-note">Use calibrated leader arms. Keyboard input below controls the base after teleop starts.</p></>}
        {mode==="replay" && <><label>Dataset<select aria-label="Replay dataset" value={repo} onChange={e=>{setRepo(e.target.value);setRoot(datasets.find(d=>d.repo_id===e.target.value)?.path||"");}}><option value="">Choose a local dataset</option>{datasets.map(d=><option key={d.path} value={d.repo_id}>{d.name} · {d.total_episodes} episodes</option>)}</select></label><label>Dataset repository<input aria-label="Dataset repository" value={repo} onChange={e=>setRepo(e.target.value)} placeholder="vulcan-studio/my-robot" required /></label><label>Dataset root<input aria-label="Dataset root" value={root} onChange={e=>setRoot(e.target.value)} placeholder="Optional local dataset path" /></label><label>Episode<input aria-label="Replay episode" type="number" min="0" step="1" value={episode} onChange={e=>setEpisode(e.target.value)} required /></label></>}
        {mode==="policy" && <><label>Policy path or repository<input aria-label="Policy path" list="lerobot-models" value={model} onChange={e=>setModel(e.target.value)} placeholder="Local checkpoint or owner/model" required /><datalist id="lerobot-models">{models.map(m=><option key={m.id} value={m.model_path||m.path||m.name}>{m.name}{m.revision ? ` · ${m.revision.slice(0,8)}` : ""}</option>)}</datalist></label><label>Task<textarea aria-label="Policy task" maxLength={1000} value={task} onChange={e=>setTask(e.target.value)} placeholder="Describe the task" required /></label><label>Duration (seconds)<input aria-label="Policy duration" type="number" min="1" max="600" value={duration} onChange={e=>setDuration(e.target.value)} required /></label></>}
        <label>Frames per second<input aria-label="Operation FPS" type="number" min="1" max="120" value={fps} onChange={e=>setFps(e.target.value)} required /></label>
        <button className="robot-primary" type="submit"><Play size={15}/>Start {mode==="policy"?"AI policy":mode}</button>
      </fieldset>
    </form>
    {installed && <button className="robot-subtle" onClick={()=>void loadResources()}>Refresh datasets & policies</button>}
    {active && <p className="robot-note" role="status">Running: {label(active)}. Process output appears in Events.</p>}
    {active==="teleop" && <div className="robot-teleop-keyboard" aria-label="Teleop base keyboard">{["w","a","s","d","q","e","r","f"].map(key=><button key={key} disabled={!runtime.fresh} aria-label={`Teleop key ${key}`} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);void runtime.run("set_lerobot_teleop_keys",{keys:[key]});}} onPointerUp={()=>void runtime.run("set_lerobot_teleop_keys",{keys:[]})} onPointerCancel={()=>void runtime.run("set_lerobot_teleop_keys",{keys:[]})}>{key.toUpperCase()}</button>)}</div>}
  </section>;
}
function RobotPackages({ w, onPackages }: { w: Workspace; onPackages: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const installed = w.runtime.snapshot?.lerobotInstalled === true;
  const manage = () => { w.setRightOpen(false); onPackages(); };
  return <section className="robot-packages" aria-label="Robot packages">
    <header className="robot-packages-heading"><h3>Packages</h3><button className="robot-subtle" aria-label="Manage robot packages" onClick={manage}>Manage<ArrowRight size={13}/></button></header>
    <details className="robot-package-card" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary aria-label="LeRobot package"><span className="robot-package-icon"><Box size={19}/></span><span className="robot-package-label"><strong>LeRobot</strong><small>Teleop, replay & AI policies</small></span><span className={`robot-package-badge ${installed ? "is-installed" : ""}`}>{installed ? "Installed" : "Optional"}</span><ChevronDown size={15} className="robot-package-chevron"/></summary>
      <div className="robot-package-content">{installed ? expanded && <LeRobotControls w={w}/> : <><p>LeRobot adds leader-arm teleoperation, dataset replay and AI policies. Drive and Status are built in.</p><button className="robot-subtle" onClick={manage}>Open packages<ArrowRight size={14}/></button></>}</div>
    </details>
    {[{id:"slam",name:"Sourccey SLAM",description:"Mapping, localization & spatial memory",status:"Local service"}].map(pkg=><button key={pkg.id} className="robot-package-shortcut" onClick={manage} aria-label={`Open ${pkg.name} package`}><span className="robot-package-icon"><Box size={19}/></span><span><strong>{pkg.name}</strong><small>{pkg.description}</small></span><small>{pkg.status}</small><ArrowRight size={14}/></button>)}
  </section>;
}
export function RobotDetails({w,onPackages,onLLMs,onMCP}:{w:Workspace;onPackages:()=>void;onLLMs:()=>void;onMCP:()=>void}) {
  if (!w.selected || !w.connected.includes(w.selected)) return w.rightOpen ? <RobotRequired onClose={()=>w.setRightOpen(false)} onDiscover={()=>{w.setFromRobots(true);w.setRightOpen(false);w.setDiscover(true);}} onLLMs={()=>{w.setRightOpen(false);onLLMs();}} onMCP={()=>{w.setRightOpen(false);onMCP();}}/> : null;
  return <ConnectedRobotDetails w={w} onPackages={onPackages}/>;
}
function ConnectedRobotDetails({ w, onPackages }: { w: Workspace; onPackages: () => void }) {
  const panel = useRef<HTMLElement>(null);
  const {robotView:section,setRobotView:setSection,camera:feed,setCamera:setFeed}=w; const [photo,setPhoto]=useState(0); const [statusTab, setStatusTab] = useState("observations");
  const [preview, setPreview] = useState(false);  const [arm,setArm] = useState("left");
  const { runtime, rightOpen, setRightOpen } = w;
  useEffect(()=>{
    if(!rightOpen)return;
    const previous=document.activeElement as HTMLElement | null; panel.current?.querySelector<HTMLButtonElement>("[data-robot-close]")?.focus();
    const keyboard=(e:KeyboardEvent)=>{
      if(e.key==="Escape"){setRightOpen(false);return;}
      if(e.key!=="Tab")return;
      const elements=Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')||[]).filter(el=>el.tabIndex>=0&&el.getClientRects().length>0);
      const first=elements[0],last=elements.at(-1);
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
    };
    document.addEventListener("keydown",keyboard);
    return()=>{document.removeEventListener("keydown",keyboard);previous?.focus();};
  },[rightOpen,setRightOpen]);
  const connection=runtime.connection;
  const cameras=connection?.observation?.cameras||[];
  const lidar=connection?.observation?.telemetry.lidar;
  const capabilities=connection?.observation?.telemetry.capabilities as {base_ready?:boolean;lift_ready?:boolean;joint_units?:string;arms?:Record<string,{ready?:boolean}>} | undefined;
  const baseReady=capabilities?.base_ready===true, liftReady=capabilities?.lift_ready===true;
  const [armed, setArmed] = useState(false);
  const [speed, setSpeed] = useState(0.2);
  const available = runtime.fresh && connection?.commandsEnabled === true && !runtime.pending && !runtime.snapshot?.activeOperation;
  const manual = available && armed && rightOpen && section === "drive";
  const drive = useManualDrive(w.selected, manual, speed, error => { setArmed(false); runtime.setError(error); });
  useEffect(() => { if (!available || !rightOpen || section !== "drive") setArmed(false); }, [available, rightOpen, section]);
  const hold=drive.hold, release=drive.release;
  useEffect(() => {
    if(!manual)return;
    const keys:Record<string,string>={w:"forward",s:"backward",a:"left",d:"right",z:"turn_left",x:"turn_right",ArrowUp:"forward",ArrowDown:"backward",ArrowLeft:"left",ArrowRight:"right",PageUp:"up",PageDown:"down",q:"up",e:"down"};
    const down=(event:KeyboardEvent)=>{
      if(event.isComposing||event.shiftKey||document.querySelector('dialog[open]')||event.repeat||event.ctrlKey||event.metaKey||event.altKey||(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable="true"],[role="tablist"]'))return;
      const direction=keys[event.key];
      if(direction && (["up","down"].includes(direction)?liftReady:baseReady)){event.preventDefault();hold(direction);}
    };
    const up=(event:KeyboardEvent)=>{if(keys[event.key]){event.preventDefault();release();}};
    window.addEventListener("keydown",down);window.addEventListener("keyup",up);
    return()=>{window.removeEventListener("keydown",down);window.removeEventListener("keyup",up);release();};
  },[manual,baseReady,liftReady,hold,release]);
  const press = (direction: string) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drive.hold(direction); },
    onPointerUp: drive.release, onPointerCancel: drive.release, onLostPointerCapture: drive.release, onBlur: drive.release,
    onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => { if (!e.repeat && [" ", "Enter"].includes(e.key)) { e.preventDefault(); drive.hold(direction); } },
    onKeyUp: (e: React.KeyboardEvent<HTMLButtonElement>) => { if ([" ", "Enter"].includes(e.key)) { e.preventDefault(); drive.release(); } },
  });
  if(!w.rightOpen)return null;

  return <>
    <button className="robot-panel-backdrop" aria-label="Close robotics backdrop" onClick={()=>w.setRightOpen(false)}/>
    <aside ref={panel} id="robot-panel" className="robot-panel" data-connected={!!w.selected} role="dialog" aria-modal="true" aria-labelledby="robot-panel-title">
      <header className="robot-panel-header panel-heading"><BackButton data-robot-close label="Close robotics" onClick={()=>w.setRightOpen(false)}/><span className="robot-header-symbol"><Bot size={20}/></span><h2 id="robot-panel-title">{w.active?.name||"Robot"}</h2></header>
      <div className="robot-panel-body">
        <div className="robot-link-status"><span><i className={runtime.fresh?"is-live":""}/>{runtime.fresh?"Connected":w.selected?"Waiting for observations":"No robot connected"}</span>{w.selected?<button onClick={w.disconnect}><Unplug size={14}/>Disconnect</button>:<button onClick={()=>{w.setDiscover(true);w.setRightOpen(false);}}>Discover robots<ArrowRight size={14}/></button>}</div>
        {runtime.error&&<p className="robot-error" role="alert">{runtime.error}</p>}
        {runtime.unavailable&&<p className="robot-note" role="status">Observation service is unavailable. Last received values are retained; movement is paused.</p>}
        <SectionTabs desktop value={section} onChange={next=>{setSection(next);setFeed("all");setArmed(false)}}/>
        {(section==="cameras"||section==="images")&&<section>
          <div className="robot-driving-heading">
            <select value={feed} aria-label="Camera feed" onChange={e=>setFeed(e.target.value)}><option value="all">All cameras</option>
              {cameras.map(item=><option key={item.name} value={item.name}>{label(item.name)}</option>)}
            </select>
            {section==="images"&&<button className="robot-subtle" disabled={!runtime.fresh} onClick={()=>setPhoto(v=>v+1)}>Refresh snapshots</button>}
          </div>
          {!cameras.some(c=>feed==="all"||feed===c.name)&&<p className="robot-note">No matching camera reported.</p>}
          <div className="robot-camera-grid">{cameras.filter(c=>feed==="all"||feed===c.name).map(c=>
            <CameraFeed key={section+c.name+photo} id={w.selected!} name={c.name} active={runtime.fresh&&c.imageAvailable} still={section==="images"}/>
          )}</div>
        </section>}
        {section==="lidar"&&(lidar?<LidarView value={lidar} fresh={runtime.fresh}/>:<p className="robot-note">Waiting for a LiDAR scan.</p>)}
        {(section==="qa"||section==="calibration")&&<Diagnostics key={section} calibration={section==="calibration"} fresh={runtime.fresh} caps={capabilities} cameras={cameras.map(c=>({name:c.name,ok:c.imageAvailable}))} lidar={(lidar as {healthy?:boolean}|undefined)?.healthy}/>}
        {section==="drive"&&<section id="robot-drive-panel" aria-label="Full controls">
          <div className="robot-driving-heading"><select aria-label="Driving camera" value={feed} onChange={e=>setFeed(e.target.value)}><option value="all">All feeds</option>{cameras.map(c=><option key={c.name} value={c.name}>{label(c.name)}</option>)}<option value="lidar">LiDAR</option></select><button className="robot-subtle" aria-pressed={preview} onClick={()=>setPreview(v=>!v)}>{preview?<Pause size={14}/>:<Play size={14}/>} {preview?"Pause":"Start view"}</button></div>
          {!preview?<div className="robot-driving-placeholder"><Camera size={30} strokeWidth={1}/><strong>Driver View</strong><p>Start for live cameras. Observations remain available in Status.</p></div>:!cameras.length&&!lidar?<div className="robot-driving-placeholder"><Camera size={28}/><p>No camera advertised in the latest observation.</p></div>:<div className="robot-camera-grid">{(feed==="all"||feed==="lidar")&&!!lidar&&<LidarView value={lidar} fresh={runtime.fresh}/>} {cameras.filter(c=>feed==="all"||c.name===feed).map(c=><CameraFeed key={`${w.selected}:${c.name}`} id={w.selected!} name={c.name} active={preview&&runtime.fresh&&c.imageAvailable}/>)}</div>}
          <section className="robot-manual-controls"><header><div><h3>Drive controls <span className="robot-built-in">Built in</span></h3><p>Hold a direction or use WASD / arrows. Z/X rotate; Q/E move the lift.</p></div><button className="robot-stop" disabled={!w.selected} onClick={()=>void runtime.run("stop_robot")}><Square size={12} fill="currentColor"/>Stop</button></header>
            <div className="robot-manual-arming"><button className="robot-subtle" disabled={!available} aria-pressed={armed} onClick={() => setArmed(v => !v)}>{armed ? "Disable controls" : "Enable controls"}</button><label>Speed<select aria-label="Drive speed" value={speed} onChange={e => {drive.release(); setSpeed(Number(e.target.value));}}><option value="0.2">Slow</option><option value="0.4">Medium</option><option value="0.6">Fast</option></select></label><small>Hold to move · release to stop</small></div>
            <div className="robot-drive-layout"><div className="robot-direction-pad">{[["turn_left","Rotate left",RotateCcw],["forward","Forward",ArrowUp],["turn_right","Rotate right",RotateCw],["left","Left",ArrowLeft],["backward","Backward",ArrowDown],["right","Right",ArrowRight]].map(([direction,name,Icon])=>{const DirectionIcon=Icon as typeof ArrowUp;return <button key={direction as string} aria-label={`Move ${String(name).toLowerCase()}`} disabled={!manual || !baseReady} {...press(direction as string)}><DirectionIcon size={20}/><span>{name as string}</span></button>;})}</div><div className="robot-lift-pad"><button disabled={!manual || !liftReady} aria-label="Lift up" {...press("up")}><ArrowUp size={18}/>Lift</button><button disabled={!manual || !liftReady} aria-label="Lift down" {...press("down")}><ArrowDown size={18}/>Lower</button></div></div>
            {!manual&&<p className="robot-note">{!w.selected?"Connect a robot to drive.":runtime.snapshot?.activeOperation?"Stop the current operation to use Drive controls.":!runtime.fresh?"Waiting for live robot status before enabling movement.":!connection?.commandsEnabled?(connection?.hostControl?.actions_enabled !== true ? "Start accepting actions on the robot to enable driving." : "Another source owns control. Stop and start actions on the robot to hand over."):"Enable controls in this window, then hold a direction."}</p>}
            <details className="robot-servo-controls"><summary>Arm joints<ChevronDown size={14}/></summary><select aria-label="Arm side" value={arm} onChange={e=>setArm(e.target.value)}><option value="left">Left arm</option><option value="right">Right arm</option></select>{JOINTS.map(joint=><div className="robot-servo-row" key={joint}><span>{label(joint)}</span><strong>{number(connection?.observation?.state[`${arm}_${joint}.pos`])}</strong><button aria-label={`Decrease ${joint}`} disabled={!manual || !capabilities?.arms?.[arm]?.ready || capabilities?.joint_units!=="normalized" || connection?.observation?.state[`${arm}_${joint}.pos`]==null} onClick={()=>void runtime.run("step_robot_joint",{side:arm,joint,delta:-1})}><Minus size={15}/></button><button aria-label={`Increase ${joint}`} disabled={!manual || !capabilities?.arms?.[arm]?.ready || capabilities?.joint_units!=="normalized" || connection?.observation?.state[`${arm}_${joint}.pos`]==null} onClick={()=>void runtime.run("step_robot_joint",{side:arm,joint,delta:1})}><Plus size={15}/></button></div>)}</details>
          </section>
        </section>}
        {section==="teleoperator"&&w.selected&&<Teleoperator id={w.selected} available={available && runtime.snapshot?.robotId===w.selected} connection={connection} installed={!!runtime.snapshot?.lerobotInstalled}/>}
        {section==="status"&&<section id="robot-status-panel" aria-label="Robot status">
          <div className="robot-status-summary"><div><Radio size={15}/><span>Kiosk<strong>{w.active?.kioskVersion ? "v"+w.active.kioskVersion : "Unknown"}</strong></span></div><div><Camera size={15}/><span>Cameras<strong>{cameras.length} reported</strong></span></div><div><Activity size={15}/><span>Observations<strong>{connection?.observationsReceived??0}</strong></span></div><div><Gauge size={15}/><span>Control<strong>{runtime.fresh&&connection?.commandsEnabled?"Manual ready":"Observe only"}</strong></span></div></div>
          <details className="telemetry-details"><summary>Telemetry and history</summary><div className="robot-state-tabs" role="tablist" aria-label="Robot telemetry" onKeyDown={event=>navigateTabs(event,["observations","actions","events"],statusTab,setStatusTab)}>{["observations","actions","events"].map(tab=><button key={tab} role="tab" data-tab={tab} tabIndex={statusTab===tab?0:-1} aria-selected={statusTab===tab} id={`robot-${tab}-tab`} aria-controls={`robot-${tab}-content`} onClick={()=>setStatusTab(tab)}>{label(tab)}</button>)}</div>
          <div role="tabpanel" id={`robot-${statusTab}-content`} aria-labelledby={`robot-${statusTab}-tab`}>{statusTab==="observations"?<Observations connection={connection}/>:<History kind={statusTab==="actions"?"Actions":"Events"} entries={(statusTab==="actions"?runtime.snapshot?.actions:runtime.snapshot?.events)||[]}/>}</div>
          </details><details className="robot-connection-details"><summary>Connection details</summary><dl><div><dt>Protocol</dt><dd>{connection?.protocolVersion??"—"}</dd></div><div><dt>Address</dt><dd>{w.active?.ipAddress||"—"}</dd></div><div><dt>Commands / observations</dt><dd>{connection?.commandPort??w.active?.commandPort??"—"} / {connection?.observationPort??w.active?.observationPort??"—"}</dd></div><div><dt>Active operation</dt><dd>{runtime.snapshot?.activeOperation||"None"}</dd></div></dl></details>
        </section>}
        {section==="status" && w.selected && <DesktopConsole id={w.selected} name={w.active?.name||w.selected}/>}
        {section==="images" && w.selected && <HarnessPanel key={`harness-${w.selected}`} robotId={w.selected} cameras={cameras} />}
        {section==="drive" && <RobotPackages key={w.selected} w={w} onPackages={onPackages}/>}
      </div>
      <footer className="robot-panel-footer"><span><i className={runtime.fresh?"is-live":""}/>{runtime.fresh?"Live robot observations":"Waiting for fresh observations"}</span><button className="robot-stop" disabled={!w.selected} onClick={()=>void runtime.run("stop_robot")}><Square size={12} fill="currentColor"/>Stop robot</button></footer>
    </aside>
  </>;
}

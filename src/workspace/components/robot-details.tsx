"use client";
import { DriveToolbar, useDriveKeyboard, useDriveDefault, driveLevels } from "./drive-toolbar";
import { StudioTab, StudioTabButtons } from "./studio-tabs";
import { RobotLogs, ActivityList } from "./robot-activity";
import { InstallLeRobot,SshSettings } from "./ssh-settings";

import { LeaderSetup } from "./leader-setup";
import { StartActions } from "./start-actions";
import { HardwareStatus, Identity, robotIdentity, cameraKeys } from "./station-overview";
import { Diagnostics, SectionTabs } from "./robot-sections";
import { HarnessPanel } from "../harness/panel";
import { Teleoperator } from "./teleoperator";
import { RobotRequired } from "./robot-required";
import { BackButton } from "./back-button";
import Image from "next/image";
import { useManualDrive } from "../hooks/use-manual-drive";
import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bot, Box, Camera, ChevronDown, Eye, Gauge, Minus, Pause, Play, Plus, Radio, RotateCcw, RotateCw, Settings2, Unplug } from "./icons";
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
  return <article className="robot-lidar-view" aria-label="LiDAR observation"><header><span><Radio size={14}/>LiDAR</span><small>{!points.length?"No scan":fresh&&lidar?.healthy?"Live":"Last received scan"} · {points.length} returns</small></header>
    <svg viewBox="-110 -110 220 220" role="img" aria-label="Top-down LiDAR distances, front at the top, range six metres"><g className="robot-lidar-grid">{[33.33,66.66,100].map(r=><circle key={r} r={r}/>)}<path d="M-100 0H100M0-100V100"/></g><text x="4" y="-93">FRONT</text>{points.map((point,index)=>{if(!Array.isArray(point)||typeof point[0]!=="number"||typeof point[1]!=="number"||!Number.isFinite(point[0])||!Number.isFinite(point[1])||point[1]<=0||point[1]>6)return null;const angle=point[0]*Math.PI/180,distance=point[1]*100/6;return <circle key={index} className="robot-lidar-return" cx={Math.sin(angle)*distance} cy={-Math.cos(angle)*distance} r="1.25"/>;})}<path className="robot-lidar-origin" d="M0-5L4 4H-4Z"/></svg>
  </article>;
}
function StatusHistory({id, tab}:{id:string; tab:string}) {
  const [entries,setEntries] = useState<RobotEvent[]>();
  const [failed,setFailed] = useState(false);
  useEffect(()=>{
    const controller = new AbortController();
    let busy = false;
    const read = async () => {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const result = await robotTool<Record<string,RobotEvent[]>>(id,"get_robot_"+tab,{limit:50},controller.signal);
        if (!controller.signal.aborted) {
          setEntries(result[tab] ?? []);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally { busy=false; }
    };
    void read();
    const timer=setInterval(read,5000);
    return ()=>{ controller.abort(); clearInterval(timer); };
  },[id,tab]);
  if(failed) return <p role="status">History unavailable. Retrying…</p>;
  if(!entries) return <p role="status">Loading…</p>;
  return <History entries={entries} kind={tab==="actions"?"Actions":"Events"}/>;
}
function History({ entries, kind }: { entries: RobotEvent[]; kind: "Actions" | "Events" }) {
  return <div className="robot-event-list" aria-label={`Robot ${kind.toLowerCase()}`}>
    {!entries.length && <p className="robot-note">No {kind.toLowerCase()} recorded for this session yet.</p>}
    {entries.map(entry => <details key={entry.id} className={`robot-event ${entry.status === "failed" ? "is-error" : ""}`}><summary><span>{label(entry.operation)}</span><small>{entry.status}</small><time>{new Date(entry.at).toLocaleTimeString()}</time></summary><pre>{JSON.stringify(entry.detail, null, 2)}</pre></details>)}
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
  const [scanning,setScanning]=useState(false);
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
    if (disabled || scanning) return;
    if (mode === "teleop" && (!leftPort.trim() || !rightPort.trim() || leftPort.trim()===rightPort.trim())) {
      runtime.setError("Choose a different port for each leader."); return;
    }
    if (mode === "teleop") void runtime.run("start_lerobot_teleop", { left_arm_port:leftPort.trim(), right_arm_port:rightPort.trim(), fps:Number(fps) });
    if (mode === "replay") void runtime.run("start_lerobot_replay", { repo_id:repo, ...(root ? {root} : {}), episode:Number(episode), fps:Number(fps) });
    if (mode === "policy") void runtime.run("start_lerobot_policy", { model_path:model, task, duration_s:Number(duration), fps:Number(fps) });
  };
  return <section className="robot-package-controls" aria-label="LeRobot controls">
    <div className="robot-operation-tabs" role="group" aria-label="LeRobot operation">{[["teleop","Teleop"],["replay","Replay"],["policy","AI policy"]].map(([id,name]) => <button key={id} aria-pressed={mode===id} onClick={()=>setMode(id!)}>{name}</button>)}</div>
    {installed&&!runtime.fresh&&<p className="robot-note">Fresh robot observations are required to start an operation.</p>}
    {mode==="teleop" && w.selected && <LeaderSetup id={w.selected} blocked={!!active||!!runtime.pending||runtime.connection?.hostControl?.actions_enabled===true && !runtime.connection.commandsEnabled}
      left={leftPort} right={rightPort} setLeft={setLeftPort} setRight={setRightPort} scanning={scanning} setScanning={setScanning}/>}
    <form onSubmit={start}>
      <fieldset disabled={scanning || !!active || !!runtime.pending}>
        {mode==="teleop" && <><label>Left leader port<input aria-label="Left leader port" value={leftPort} onChange={e=>setLeftPort(e.target.value)} placeholder="/dev/ttyACM0 or COM3" required /></label><label>Right leader port<input aria-label="Right leader port" value={rightPort} onChange={e=>setRightPort(e.target.value)} placeholder="/dev/ttyACM1 or COM4" required /></label></>}
        {mode==="replay" && <><label>Dataset<select aria-label="Replay dataset" value={repo} onChange={e=>{setRepo(e.target.value);setRoot(datasets.find(d=>d.repo_id===e.target.value)?.path||"");}}><option value="">Choose a local dataset</option>{datasets.map(d=><option key={d.path} value={d.repo_id}>{d.name} · {d.total_episodes} episodes</option>)}</select></label><label>Dataset repository<input aria-label="Dataset repository" value={repo} onChange={e=>setRepo(e.target.value)} placeholder="vulcan-studio/my-robot" required /></label><label>Dataset root<input aria-label="Dataset root" value={root} onChange={e=>setRoot(e.target.value)} placeholder="Optional local dataset path" /></label><label>Episode<input aria-label="Replay episode" type="number" min="0" step="1" value={episode} onChange={e=>setEpisode(e.target.value)} required /></label></>}
        {mode==="policy" && <><label>Policy path or repository<input aria-label="Policy path" list="lerobot-models" value={model} onChange={e=>setModel(e.target.value)} placeholder="Local checkpoint or owner/model" required /><datalist id="lerobot-models">{models.map(m=><option key={m.id} value={m.model_path||m.path||m.name}>{m.name}{m.revision ? ` · ${m.revision.slice(0,8)}` : ""}</option>)}</datalist></label><label>Task<textarea aria-label="Policy task" maxLength={1000} value={task} onChange={e=>setTask(e.target.value)} placeholder="Describe the task" required /></label><label>Duration (seconds)<input aria-label="Policy duration" type="number" min="1" max="600" value={duration} onChange={e=>setDuration(e.target.value)} required /></label></>}
        <label>Frames per second<input aria-label="Operation FPS" type="number" min="1" max="120" value={fps} onChange={e=>setFps(e.target.value)} required /></label>
        <button className="robot-primary" disabled={disabled || scanning || (mode==="teleop" && (!leftPort.trim()||!rightPort.trim()||leftPort.trim()===rightPort.trim()))} type="submit"><Play size={15}/>Start {mode==="policy"?"AI policy":mode}</button>
      </fieldset>
    </form>
    {installed && mode!=="teleop" && <button className="robot-subtle" onClick={()=>void loadResources()}>Refresh datasets & policies</button>}
    {active && <p className="robot-note" role="status">Running: {label(active)}. Process output appears in Events.</p>}
    {active==="teleop" && <div className="robot-teleop-keyboard" aria-label="Teleop base keyboard">{["w","a","s","d","q","e","r","f"].map(key=><button key={key} disabled={!runtime.fresh} aria-label={`Teleop key ${key}`} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);void runtime.run("set_lerobot_teleop_keys",{keys:[key]});}} onPointerUp={()=>void runtime.run("set_lerobot_teleop_keys",{keys:[]})} onPointerCancel={()=>void runtime.run("set_lerobot_teleop_keys",{keys:[]})}>{key.toUpperCase()}</button>)}</div>}
  </section>;
}
function RobotPackages({ w, onPackages, compact }: { w: Workspace; compact?: boolean; onPackages: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const card = useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    const open=(event: Event)=>{
      const detail=(event as CustomEvent).detail;
      if (detail?.robot!==w.selected || detail.panel!=="leaders" || !card.current) return;
      card.current.open=true;
      card.current.scrollIntoView({block:"nearest"});
    };
    window.addEventListener("studio-setup",open);
    return ()=>window.removeEventListener("studio-setup",open);
  },[w.selected]);
  const installed = w.runtime.snapshot?.lerobotInstalled === true;
  const manage = () => { w.setRightOpen(false); onPackages(); };
  if (compact) return <details className="drive-teleop" ref={card} onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary role="button"><Radio size={15}/>Teleoperator<ChevronDown size={14}/></summary>
    <div className="robot-package-content">
      <button type="button" className="robot-subtle" onClick={()=>w.setRobotView("teleoperator")}><Camera size={15}/>Camera teleoperator</button>
      {installed ? expanded && <LeRobotControls w={w}/> : <InstallLeRobot/>}
    </div>
  </details>;
  return <section className="robot-packages" aria-label="Robot packages">
    <header className="robot-packages-heading"><h3>Teleoperator</h3><button className="robot-subtle" aria-label="Manage robot packages" onClick={manage}>Manage<ArrowRight size={13}/></button></header>
    <details ref={card} className="robot-package-card" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary aria-label="LeRobot package"><span className="robot-package-icon"><Box size={19}/></span><span className="robot-package-label"><strong>Connect teleoperator</strong><small>LeRobot · USB leaders, replay &amp; policies</small></span><span className={`robot-package-badge ${installed ? "is-installed" : ""}`}>{installed ? "Installed" : "Optional"}</span><ChevronDown size={15} className="robot-package-chevron"/></summary>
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
  const [expandedStatus,setExpandedStatus]=useState(false);
  const [preview, setPreview] = useState(true);  const [arm,setArm] = useState("left");
  const { runtime, rightOpen, setRightOpen } = w;
  useEffect(()=>{ if(!rightOpen || section!=="status") setExpandedStatus(false); },[section,rightOpen,w.selected]);
  useEffect(()=>{
    if(!rightOpen)return;
    const previous=document.activeElement as HTMLElement | null; panel.current?.querySelector<HTMLButtonElement>("[data-robot-close]")?.focus();
    const keyboard=(e:KeyboardEvent)=>{
      if(e.key==="Escape" && !document.querySelector("dialog[open]")) setRightOpen(false);
    };
    document.addEventListener("keydown",keyboard);
    return()=>{document.removeEventListener("keydown",keyboard);previous?.focus();};
  },[rightOpen,setRightOpen]);
  const info = robotIdentity(w.active);
  const connection=runtime.connection;
  const cameras=connection?.observation?.cameras||[];
  const lidar=connection?.observation?.telemetry.lidar;
  const capabilities=connection?.observation?.telemetry.capabilities as {base_ready?:boolean;lift_ready?:boolean;joint_units?:string;arms?:Record<string,{ready?:boolean}>} | undefined;
  const drivers=connection?.hostControl?.drivers;
  const busy=(part:string)=>!!drivers?.[part] && drivers[part]!=="lan";
  const baseReady=capabilities?.base_ready===true && !busy("base");
  const liftReady=capabilities?.lift_ready===true && !busy("lift");
  const [armed, setArmed] = useState(false);
  const [gesturesMode, chooseGestures] = useState(false);
  const localOperator = section==="teleoperator" && !gesturesMode;
  const showPad = section==="drive" || localOperator;
  useEffect(()=>{ if(section!=="teleoperator" || !rightOpen) chooseGestures(false); },[section,rightOpen]);
  const [level, setLevel] = useState(1);
  const speed = driveLevels[level] ?? driveLevels[0];
  const fresh = runtime.fresh && runtime.snapshot?.robotId === w.selected;
  const ready = fresh && connection?.commandsEnabled === true && !runtime.snapshot?.activeOperation;
  const available = ready && !runtime.pending;
  useDriveDefault(w.selected, rightOpen && showPad,
    fresh ? connection?.hostControl?.actions_enabled : undefined, ready, setArmed);
  const manual = available && armed && rightOpen && showPad;
  const drive = useManualDrive(w.selected, manual, speed, error => {
    if (!error.includes("Another driver is using")) setArmed(false);
    runtime.setError(error);
  });

  const control = connection?.hostControl;
  const hint = !fresh ? "Waiting for live observations"
    : control?.actions_enabled === false ? "Start the robot to drive"
    : control?.owner && control.owner !== "lan" ? "Another controller is driving"
    : runtime.snapshot?.activeOperation ? "Another operation is running"
    : !ready ? "Waiting for the command link"
    : !armed ? "Select Enable to drive"
    : busy("base") ? "Wheels in use by web"
    : busy("lift") ? "Lift in use by web"
    : busy(arm) ? "Selected arm in use by web"
    : !baseReady ? "Wheel controls unavailable"
    : "WASD / arrows drive · Z/X rotate · Q/E lift · Release to stop";
  const hold=drive.hold, release=drive.release;
  const keyboardDrive = useCallback((key: string, pressed: boolean) => {
    if (!pressed) { release(); return; }
    const directions: Record<string,string> = {
      w:"forward", s:"backward", a:"left", d:"right", z:"turn_left", x:"turn_right", q:"up", e:"down"
    };
    const direction = directions[key];
    if (direction && (key==="q" || key==="e" ? liftReady : baseReady)) hold(direction);
  }, [hold, release, liftReady, baseReady]);
  useDriveKeyboard(panel, manual, keyboardDrive);
  const press = (direction: string) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => { e.preventDefault(); e.currentTarget.focus({preventScroll:true}); e.currentTarget.setPointerCapture(e.pointerId); drive.hold(direction); },
    onPointerUp: drive.release, onPointerCancel: drive.release, onLostPointerCapture: drive.release, onBlur: drive.release,
    onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => { if (!e.repeat && [" ", "Enter"].includes(e.key)) { e.preventDefault(); drive.hold(direction); } },
    onKeyUp: (e: React.KeyboardEvent<HTMLButtonElement>) => { if ([" ", "Enter"].includes(e.key)) { e.preventDefault(); drive.release(); } },
  });
  if(!w.rightOpen)return null;

  return <>
    <aside ref={panel} tabIndex={-1} id="robot-panel" className="robot-panel station-panel" data-connected={!!w.selected}
      role="dialog" aria-label={info.name} onBlur={event=>{
        if (!event.currentTarget.contains(event.relatedTarget as Node | null) && manual) {
          release();
        }
      }}>
      <header className="robot-panel-header panel-heading"><BackButton data-robot-close label="Close robotics" onClick={()=>w.setRightOpen(false)}/><Identity info={info}/></header>
      <div className="robot-panel-body">
        <div className="robot-link-status"><span><i className={runtime.fresh?"is-live":""}/>{runtime.fresh?"Connected":w.selected?"Waiting for observations":"No robot connected"}</span>{w.selected?<button onClick={w.disconnect}><Unplug size={14}/>Disconnect</button>:<button onClick={()=>{w.setDiscover(true);w.setRightOpen(false);}}>Discover robots<ArrowRight size={14}/></button>}</div>
        {runtime.error&&<p className="robot-error" role="alert">{runtime.error}</p>}
        {runtime.unavailable&&<p className="robot-note" role="status">Observation service is unavailable. Last received values are retained; movement is paused.</p>}
        <SectionTabs desktop value={section} onChange={next=>{setSection(next);setFeed("all");if(next!=="drive" && next!=="teleoperator")setArmed(false);if(next==="drive")setPreview(true)}}><StudioTabButtons tabs={w.studio}/></SectionTabs>
        {w.studio.active && <StudioTab key={w.studio.active.key} tabs={w.studio} telemetry={connection?.observation?.telemetry}
          fresh={fresh} lidar={<LidarView value={lidar} fresh={fresh}/>} activity={<ActivityList activity={w.activity}/>}
          camera={name=><CameraFeed id={w.selected!} name={name} active={fresh && !!cameras.find(c=>c.name===name)?.imageAvailable}/>}/>}
        {section==="settings" && <SshSettings key={String(w.selected)+info.ip} robot={w.selected||""} ip={info.ip}/>}
        {(section==="cameras"||section==="images")&&<section>
          <div className="robot-driving-heading">
            <select value={feed} aria-label="Camera feed" onChange={e=>setFeed(e.target.value)}><option value="all">All cameras</option>
              {cameras.map(item=><option key={item.name} value={item.name}>{label(item.name)}</option>)}
            </select>
            {section==="images"&&<button className="robot-subtle" disabled={!runtime.fresh} onClick={()=>setPhoto(v=>v+1)}>Refresh snapshots</button>}
          </div>
          {!cameras.some(c=>feed==="all"||feed===c.name)&&<p className="robot-note">No matching camera reported.</p>}
          <div className="robot-camera-grid">{(section==="cameras" && feed==="all"
            ? [...cameraKeys.map(name => cameras.find(c=>c.name===name) || {name,imageAvailable:false}), ...cameras.filter(c=>!cameraKeys.includes(c.name))]
            : cameras).filter(c=>feed==="all"||feed===c.name).map(c=>
            <CameraFeed key={section+c.name+photo} id={w.selected!} name={c.name} active={runtime.fresh&&c.imageAvailable} still={section==="images"}/>
          )}
            {section==="cameras" && feed==="all" && <LidarView value={lidar} fresh={runtime.fresh}/>}
          </div>
        </section>}
        {section==="lidar"&&(lidar?<LidarView value={lidar} fresh={runtime.fresh}/>:<p className="robot-note">Waiting for a LiDAR scan.</p>)}
        {(section==="qa"||section==="calibration")&&<Diagnostics key={section} calibration={section==="calibration"} fresh={runtime.fresh} caps={capabilities} cameras={cameras.map(c=>({name:c.name,ok:c.imageAvailable}))} lidar={(lidar as {healthy?:boolean}|undefined)?.healthy}/>}
        {(section==="drive" || section==="teleoperator")&&<section id="robot-drive-panel" aria-label="Full controls">
          <div className="drive-console">
          {section==="teleoperator" ? <Teleoperator key={w.selected} id={w.selected!} available={available}
            connection={connection} installed={!!runtime.snapshot?.lerobotInstalled}
            gesturesMode={gesturesMode} chooseGestures={mode=>{release();chooseGestures(mode)}}/> : <>
          <div className="drive-head">
          <div className="robot-driving-heading"><strong>Live view</strong>
            <button className="robot-subtle" aria-pressed={preview} onClick={()=>setPreview(v=>!v)}>{preview?<Pause size={14}/>:<Play size={14}/>} {preview?"Pause":"Start view"}</button>
          </div>
          <RobotPackages compact key={w.selected} w={w} onPackages={onPackages}/>
          </div>
          {preview && <div className="robot-camera-grid">
            {[...cameraKeys.map(name=>cameras.find(c=>c.name===name)||{name,imageAvailable:false}),...cameras.filter(c=>!cameraKeys.includes(c.name))].map(c=>
              <CameraFeed key={c.name} id={w.selected!} name={c.name} active={runtime.fresh&&c.imageAvailable}/>)}
            <LidarView value={lidar} fresh={runtime.fresh}/>
          </div>}
          </>}
          {showPad && <section className="robot-manual-controls">
            <DriveToolbar level={level} select={i=>{release();setLevel(i)}} ready={available}
              locked={!armed || !ready} toggle={()=>{release();setArmed(v=>!v)}}/>
            <div className="robot-drive-layout"><div className="robot-direction-pad">{[["turn_left","Rotate left",RotateCcw],["forward","Forward",ArrowUp],["turn_right","Rotate right",RotateCw],["left","Left",ArrowLeft],["backward","Backward",ArrowDown],["right","Right",ArrowRight]].map(([direction,name,Icon])=>{const DirectionIcon=Icon as typeof ArrowUp;return <button key={direction as string} aria-label={`Move ${String(name).toLowerCase()}`} disabled={!manual || !baseReady} {...press(direction as string)}><DirectionIcon size={20}/><span>{name as string}</span></button>;})}</div><div className="robot-lift-pad"><button disabled={!manual || !liftReady} aria-label="Lift up" {...press("up")}><ArrowUp size={18}/>Lift</button><button disabled={!manual || !liftReady} aria-label="Lift down" {...press("down")}><ArrowDown size={18}/>Lower</button></div></div>
            <p className="drive-hint">{hint}</p>
            <details className="robot-servo-controls"><summary>Arm joints<ChevronDown size={14}/></summary><select aria-label="Arm side" value={arm} onChange={e=>setArm(e.target.value)}><option value="left">Left arm</option><option value="right">Right arm</option></select>{JOINTS.map(joint=><div className="robot-servo-row" key={joint}><span>{label(joint)}</span><strong>{number(connection?.observation?.state[`${arm}_${joint}.pos`])}</strong><button aria-label={`Decrease ${joint}`} disabled={!manual || busy(arm) || !capabilities?.arms?.[arm]?.ready || capabilities?.joint_units!=="normalized" || connection?.observation?.state[`${arm}_${joint}.pos`]==null} onClick={()=>void runtime.run("step_robot_joint",{side:arm,joint,delta:-1})}><Minus size={15}/></button><button aria-label={`Increase ${joint}`} disabled={!manual || busy(arm) || !capabilities?.arms?.[arm]?.ready || capabilities?.joint_units!=="normalized" || connection?.observation?.state[`${arm}_${joint}.pos`]==null} onClick={()=>void runtime.run("step_robot_joint",{side:arm,joint,delta:1})}><Plus size={15}/></button></div>)}</details>
          </section>}
          </div>
        </section>}
        {section==="status"&&<section id="robot-status-panel" aria-label="Robot status">
          <HardwareStatus telemetry={connection?.observation?.telemetry} fresh={runtime.fresh}/>
          <details className="telemetry-details" onToggle={e=>setExpandedStatus(e.currentTarget.open)}><summary>Telemetry and history</summary>{expandedStatus && <><div className="robot-state-tabs" role="tablist" aria-label="Robot telemetry" onKeyDown={event=>navigateTabs(event,["observations","actions","events"],statusTab,setStatusTab)}>{["observations","actions","events"].map(tab=><button key={tab} role="tab" data-tab={tab} tabIndex={statusTab===tab?0:-1} aria-selected={statusTab===tab} id={`robot-${tab}-tab`} aria-controls={`robot-${tab}-content`} onClick={()=>setStatusTab(tab)}>{label(tab)}</button>)}</div>
          <div role="tabpanel" id={`robot-${statusTab}-content`} aria-labelledby={`robot-${statusTab}-tab`}>{statusTab==="observations"?<Observations connection={connection}/>:<StatusHistory id={w.selected!} tab={statusTab} key={w.selected+":"+statusTab}/>}</div></>}
          </details><details className="robot-connection-details"><summary>Connection details</summary><dl><div><dt>Protocol</dt><dd>{connection?.protocolVersion??"—"}</dd></div><div><dt>Address</dt><dd>{w.active?.ipAddress||"—"}</dd></div><div><dt>Commands / observations</dt><dd>{connection?.commandPort??w.active?.commandPort??"—"} / {connection?.observationPort??w.active?.observationPort??"—"}</dd></div><div><dt>Active operation</dt><dd>{runtime.snapshot?.activeOperation||"None"}</dd></div></dl></details>
        </section>}
        {section==="calibration" && <RobotPackages key={w.selected} w={w} onPackages={onPackages}/>}
        {section==="images" && w.selected && <HarnessPanel key={`harness-${w.selected}`} robotId={w.selected} cameras={cameras} />}

      </div>
      <StartActions stopStatus={w.activity.stopStatus} logs={<RobotLogs activity={w.activity} onOpen={drive.release}/>} key={String(w.selected)+info.ip} robot={w.selected || ""} ip={info.ip}
        fresh={runtime.fresh && runtime.snapshot?.robotId===w.selected} enabled={connection?.hostControl?.actions_enabled}
        owner={connection?.hostControl?.owner} busy={!!runtime.snapshot?.activeOperation || !!runtime.pending}
        settings={()=>{setArmed(false);setSection("settings")}}
        refresh={runtime.refresh}
        stop={()=>{setArmed(false);drive.release();w.activity.requestStop();void runtime.run("stop_robot")}}/>
    </aside>
  </>;
}

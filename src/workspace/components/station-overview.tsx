import { Activity, Camera, Cpu, Bot } from "lucide-react";

type Reading = { connected?: boolean; healthy?: boolean; age_s?: number };
type Sample = {
  motors?: Record<string, Reading>;
  cameras?: Record<string, Reading | boolean>;
  video?: Record<string, Reading>;
  imu?: Reading;
  lidar?: Reading;
  events?: { audio_state?: { speaker_connected?: boolean; microphone_connected?: boolean } };
  battery?: Reading & { state_of_charge?: number; enabled?: boolean; error?: string; voltage?: number; chem_id?: number; max_error?: number };
};

export const cameraKeys = ["front_left", "front_bottom", "front_right", "wrist_left", "wrist_right"];
const joints = ["shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"];
const title = (key: string) => key.charAt(0).toUpperCase() + key.slice(1).replaceAll("_", " ");

export function robotIdentity(robot?: { name: string; model: string; ipAddress?: string; kioskVersion?: string },
  host?: { address: string; version?: string }) {
  const parts = robot?.name.split(/\s+·\s+/) || [];
  const ip = host?.address || robot?.ipAddress || parts.find(v => /^\d+(?:\.\d+){3}$/.test(v));
  const version = host?.version || robot?.kioskVersion || parts.find(v => /^v\d+\./.test(v));
  const name = parts.find(v => v !== ip && !/^v\d+\./.test(v)) || robot?.model || "Sourccey";
  return { name: name === "sourccey" ? "Sourccey" : name, ip, version: version?.replace(/^v/i, "") };
}

// Keep the canonical spelling in transcripts. The robot's speech engine
// reads the unmodified brand as "sour-ksy". Use its long final ee sound.
export function speakerText(text:string){
  return text.replace(/\bSourccey\b/gi,"Source-ee");
}

export function Identity({ info }: { info: ReturnType<typeof robotIdentity> }) {
  return <div className="station-identity">
    <strong>{info.name}</strong>
    {info.name==="Sourccey" && <small className="robot-pronunciation" title="Pronounced Source-ee">SOURCE-ee</small>}
    <span>IP <b>{info.ip || "Unavailable"}</b></span>
    <span>Firmware Version <b>{info.version ? "v" + info.version : "Unknown"}</b></span>
  </div>;
}

function batteryHealth(b: Sample["battery"]) {
  if (b === undefined) return undefined;
  return !!b && b.enabled !== false && b.healthy !== false && !b.error &&
    (b.age_s === undefined || (b.age_s >= 0 && b.age_s < 15)) &&
    typeof b.voltage === "number" && b.voltage >= 6 && b.voltage <= 18 &&
    (b.chem_id === undefined || b.chem_id === 0x4203) &&
    (b.max_error == null || (b.max_error >= 0 && b.max_error < 90));
}

export function motorHealth(sample:Sample|undefined,side:string) {
  return joints.map(joint=>{
    const m = sample?.motors?.[side+"_"+joint];
    const recent = typeof m?.age_s==="number" && m.age_s>=0 && m.age_s<10;
    return {id:side+"_"+joint,name:title(joint),ok:recent && typeof m?.connected==="boolean"?m.connected:undefined};
  });
}

export function hardwareGroups(telemetry:Sample|undefined,fresh:boolean) {
  const sample = fresh ? telemetry : undefined;
  const audio = sample?.events?.audio_state;
  const arms = ["left", "right"].map(side => ({
    label: title(side) + " arm", Icon: Bot,
    rows: motorHealth(sample,side),
  }));
  const groups = [...arms, { label: "Cameras", Icon: Camera, rows: cameraKeys.map(key => {
    const c = sample?.cameras?.[key];
    return { id:key,name: title(key.replace(/^wrist_(.*)/, "$1_wrist")), ok: typeof c === "boolean" ? c : c?.healthy ?? sample?.video?.[key]?.healthy };
  }) }, { label: "Devices", Icon: Cpu, rows: [
    { id:"speaker", name: "Speakers", ok: audio?.speaker_connected },
    { id:"microphone", name: "Microphone", ok: audio?.microphone_connected },
    { id:"imu", name: "IMU", ok: sample?.imu?.healthy },
    { id:"lidar", name: "LiDAR", ok: sample?.lidar?.healthy },
    { id:"battery", name: "Battery", ok: batteryHealth(sample?.battery) },
  ] }];
  return groups;
}

// Use the same checks as Status, including unknown readings. Only expose
// the selected robot and allowlisted fields, never session tokens or logs.
export function hardwareSnapshot(telemetry:Sample|undefined,fresh:boolean,state?:Record<string,number>) {
  const hardware=Object.fromEntries(hardwareGroups(telemetry,fresh).map(({label,rows})=>
    [label,Object.fromEntries(rows.map(({name,ok})=>[name,ok??null]))]));
  const battery=fresh ? telemetry?.battery : undefined;
  const positions=fresh && state ? Object.fromEntries(Object.entries(state).filter(([key,v])=>
    /^(z|(left|right)_(shoulder_pan|shoulder_lift|elbow_flex|wrist_flex|wrist_roll|gripper))\.pos$/.test(key) && Number.isFinite(v))) : {};
  const pose=(telemetry as {capabilities?:{calibration_pose?:Record<string,number>}}|undefined)?.capabilities?.calibration_pose;
  const calibrationPose=fresh && pose?Object.fromEntries(Object.entries(pose).filter(([key,v])=>
    /^(left|right)_(shoulder_pan|shoulder_lift|elbow_flex|wrist_flex|wrist_roll|gripper)(\.pos)?$/.test(key) && Number.isFinite(v))):null;
  return {fresh,hardware,positions,calibrationPose,cameraNames:cameraKeys,
    battery:battery?{voltage:battery.voltage,percent:battery.state_of_charge}:null};
}

export function HardwareStatus({ telemetry, fresh }: { telemetry?: Sample; fresh: boolean }) {
  const groups=hardwareGroups(telemetry,fresh);
  const rows = groups.flatMap(g => g.rows);
  const connected = rows.filter(r => r.ok === true).length;
  const unknown = rows.filter(r => typeof r.ok !== "boolean").length;
  return <section className="station-health" aria-label="Hardware connections">
    <header><Activity size={17}/><strong>{connected} / {rows.length} connected</strong>
      {unknown > 0 && <span>{unknown} unknown</span>}</header>
    <div>{groups.map(({label, Icon, rows}) => <section key={label} aria-label={label}>
      <h3><Icon size={15}/>{label}<small>{rows.filter(r=>r.ok===true).length} / {rows.length}</small></h3>
      <dl>{rows.map(({name, ok}) => <div key={name}><dt>{name}</dt>
        <dd data-state={ok === true ? "up" : ok === false ? "down" : "unknown"}>
          {ok === true ? "Connected" : ok === false ? "Offline" : "Unknown"}
        </dd></div>)}</dl>
    </section>)}</div>
    {unknown > 0 && <small>{fresh ? "Unknown means no recent health reading was reported." : "Waiting for fresh hardware readings."}</small>}
  </section>;
}

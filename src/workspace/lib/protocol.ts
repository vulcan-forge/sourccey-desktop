export type Robot = {
  id: string;
  name: string;
  model: string;
  battery: number | null;
  latency: number | null;
  temperature: number | null;
  signal: number | null;
  readOnly?: boolean;
  bridgeId?: string;
  ipAddress?: string;
  commandPort?: number;
  observationPort?: number;
  hostRunning?: boolean;
  kioskVersion?: string;
};
export type ServerEvent = {
  type: string;
  robots?: Robot[];
  robot?: Robot;
  robotId?: string;
  mode?: string;
  status?: string;
  message?: string;
  action?: string;
  requestId?: string;
};
export function parseEvent(raw: string): ServerEvent | null {
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data.type !== "string") return null;
    const isRobot = (r: Robot) =>
      r &&
      typeof r.id === "string" &&
      typeof r.name === "string" &&
      typeof r.model === "string" &&
      [r.battery, r.latency, r.temperature, r.signal].every(
        (v) => v === null || Number.isFinite(v),
      );
    if (
      data.type === "discovered" &&
      (!Array.isArray(data.robots) || !data.robots.every(isRobot))
    )
      return null;
    if (data.type === "telemetry" && !isRobot(data.robot)) return null;
    if (data.message !== undefined && typeof data.message !== "string")
      return null;
    if (data.robotId !== undefined && typeof data.robotId !== "string")
      return null;
    return data;
  } catch {
    return null;
  }
}

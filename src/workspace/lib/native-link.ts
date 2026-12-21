import type { Robot } from "./protocol";

// Discovery is a directory. Native commands and observations still use IPC.
export function nativeLinks(native: boolean, robots: Robot[], connected: string[]) {
  if (!native) return [];
  return robots.filter(robot => robot.bridgeId === "desktop-lan" && connected.includes(robot.id));
}

export function mergeDiscovery(found: Robot[], retained: Robot[]) {
  // A rescan must not silently move an active driver to another address.
  const active = new Set(retained.map(robot => robot.id));
  return [...retained, ...found.filter(robot => !active.has(robot.id))];
}

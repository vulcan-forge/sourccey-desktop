"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { robotTool, type RobotSnapshot } from "../lib/robot-runtime";
export function useRobotRuntime(robotId: string | null) {
  const [snapshot, setSnapshot] = useState<RobotSnapshot | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const current = useRef(robotId); current.current = robotId;
  const refresh = useCallback(async (id = robotId, signal?: AbortSignal) => {
    if (!id) return;
    const data = await robotTool<RobotSnapshot>(id, "get_robot_observations", { include_history:true }, signal);
    if (!signal?.aborted && current.current === id) { setSnapshot(data); setUnavailable(false); }
  }, [robotId]);
  useEffect(() => {
    setSnapshot(null); setError(""); setPending(null); setUnavailable(false);
    if (!robotId) return;
    const controller = new AbortController();
    let inFlight = false;
    const poll = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try { await refresh(robotId, controller.signal); }
      catch { if (!controller.signal.aborted && current.current === robotId) setUnavailable(true); }
      finally { inFlight = false; }
    };
    void poll(); const timer = setInterval(() => void poll(), 1000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [robotId, refresh]);
  const run = useCallback(async (name: string, args: Record<string, unknown> = {}) => {
    const id = robotId;
    if (!id) return false;
    setPending(name); setError("");
    try {
      const result = await robotTool<{ status?: string; errors?: string[] }>(id, name, args);
      if (current.current !== id) return true;
      if (result?.status === "stop_incomplete") setError(`Stop could not be fully confirmed. ${result.errors?.join(" ") || "Check the robot."}`);
      await refresh(id);
      return true;
    } catch (e) { if (current.current === id) setError(e instanceof Error ? e.message : String(e)); return false; }
    finally { if (current.current === id) setPending(null); }
  }, [robotId, refresh]);
  const connection = snapshot?.connection;
  const fresh = !unavailable && connection?.status === "connected" && connection.observationAgeSeconds !== null && connection.observationAgeSeconds !== undefined && connection.observationAgeSeconds < 1;
  return { snapshot, connection, fresh, unavailable, error, setError, pending, run, refresh };
}

"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { robotTool, type RobotSnapshot } from "../lib/robot-runtime";
export function useRobotRuntime(robotId: string | null, liveView: boolean) {
  const [snapshot, setSnapshot] = useState<RobotSnapshot | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const current = useRef(robotId); current.current = robotId;
  const issued = useRef(0);
  const lost = useRef(false);
  const applied = useRef(0);
  const refresh = useCallback(async (id = robotId, signal?: AbortSignal) => {
    if (!id) return;
    const revision=++issued.current;
    // Bound read stalls. A newer successful poll supersedes an older timeout.
    const timeout = AbortSignal.timeout(1800);
    const request = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let data: RobotSnapshot;
    try {
      data = await robotTool<RobotSnapshot>(id, "get_robot_capabilities", {}, request);
      request.throwIfAborted();
    } catch (error) {
      if (!signal?.aborted && current.current === id && revision > applied.current) {
        applied.current = revision;
        lost.current = true;
        setUnavailable(true);
      }
      throw error;
    }
    if (!signal?.aborted && current.current === id && revision > applied.current) {
      applied.current=revision;
      // A crashed bridge may briefly return no connection. Keep the last
      // instruments for this robot only, explicitly gated as unavailable.
      setSnapshot(previous => !data.connection && previous?.robotId === id
        ? { ...data, connection: previous.connection } : data);
      const link=data.connection;
      setUnavailable(!link);
      lost.current = link?.status !== "connected" || (link.observationAgeSeconds ?? Infinity) >= 1;
      if (link?.status==="connected" && (link.observationAgeSeconds ?? Infinity)<1 && link.hostControl?.actions_enabled===false)
        setError(old=>old.startsWith("Stop could not be fully confirmed.") ? "" : old);
    }
  }, [robotId]);
  useEffect(() => {
    setSnapshot(null); setError(""); setPending(null); setUnavailable(false);
  }, [robotId]);
  useEffect(() => {
    if (!robotId) return;
    const controller = new AbortController();
    let inFlight = false;
    const poll = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try { await refresh(robotId, controller.signal); }
      catch { /* refresh records only the latest failure */ }
      finally { inFlight = false; }
    };
    let timer: ReturnType<typeof setTimeout>;
    const cycle = async () => {
      await poll();
      if (!controller.signal.aborted)
        timer = setTimeout(cycle, liveView ? (lost.current ? 300 : 1000) : 5000);
    };
    void cycle();
    document.addEventListener("visibilitychange", poll);
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", poll); };
  }, [robotId, refresh, liveView]);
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
  const fresh = !unavailable && snapshot?.robotId === robotId &&
    (connection?.observationsFresh ?? (connection?.status === "connected" && (connection?.observationAgeSeconds ?? Infinity) < 1));
  return { snapshot, connection, fresh, unavailable, error, setError, pending, run, refresh };
}

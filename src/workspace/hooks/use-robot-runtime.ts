"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { robotTool, type RobotSnapshot } from "../lib/robot-runtime";
export function useRobotRuntime(robotId: string | null, liveView: boolean, statusOpen=false) {
  const [snapshot, setSnapshot] = useState<RobotSnapshot | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const current = useRef(robotId); current.current = robotId;
  const issued = useRef(0);
  const lost = useRef(false);
  const lastGood = useRef(-Infinity);
  const applied = useRef(0);
  const refresh = useCallback(async (id = robotId, signal?: AbortSignal, compact=false) => {
    if (!id) return;
    const revision=++issued.current;
    // Bound read stalls. A newer successful poll supersedes an older timeout.
    const timeout = AbortSignal.timeout(1800);
    const request = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let data: RobotSnapshot;
    try {
      const read = () => robotTool<RobotSnapshot>(id, "get_robot_capabilities", compact?{joint_feedback:true}:{}, request);
      try {
        data = await read();
      } catch (error) {
        // Only retry transient metadata reads with recent feedback. Never
        // extend the original deadline, repeat actions or retry stale links.
        const transient = /timed? ?out|temporarily unavailable|failed to fetch|broken pipe|networkerror/i;
        if (request.aborted || current.current !== id || lost.current ||
            performance.now()-lastGood.current>1200 || !transient.test(String(error))) throw error;
        await new Promise(resolve=>setTimeout(resolve,35));
        request.throwIfAborted();
        if (current.current !== id || revision<=applied.current) return;
        data = await read();
      }
      request.throwIfAborted();
    } catch (error) {
      if (revision<=applied.current) return;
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
      setSnapshot(previous => {
        if (previous?.robotId !== id) return data;
        if (!data.connection) return {...data,connection:previous.connection};
        const latest=data.connection.observation, prior=previous.connection;
        if (!compact || !latest || !prior?.observation || prior.linkEpoch!==data.connection.linkEpoch) return data;
        // Only carry display sensors forward. Never fill missing permissions
        // or state from an old sample, even during a partial reconnect.
        const {lidar,battery,imu,cameras,video,motors,events}=prior.observation.telemetry;
        const telemetry={lidar,battery,imu,cameras,video,motors,events,...latest.telemetry};
        return {...data,connection:{...data.connection,observation:{...latest,telemetry}}};
      });
      const link=data.connection;
      setUnavailable(!link);
      lost.current = link?.status !== "connected" || (link.observationAgeSeconds ?? Infinity) >= 1;
      if (!lost.current && link?.observationsFresh!==false) lastGood.current=performance.now();
      if (link?.status==="connected" && (link.observationAgeSeconds ?? Infinity)<1 && link.hostControl?.actions_enabled===false)
        setError(old=>old.startsWith("Stop could not be fully confirmed.") ? "" : old);
    }
  }, [robotId]);
  useEffect(() => {
    lastGood.current=-Infinity;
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
    window.addEventListener("online",poll);
    return () => {
      controller.abort(); clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online",poll);
    };
  }, [robotId, refresh, liveView, statusOpen]);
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

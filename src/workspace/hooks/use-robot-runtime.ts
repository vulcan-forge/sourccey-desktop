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
  const recover = useRef<(() => void) | null>(null);
  const lastFullEpoch = useRef<string | undefined>(undefined);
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
        recover.current?.();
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
      // Observation freshness and command availability are independent. A
      // missing native status is returned as a successful read with null data.
      lost.current = !link || link.status !== "connected" || link.commandReady===false ||
        link.observationsFresh===false || (link.observationAgeSeconds ?? Infinity) >= 1;
      if (!compact && link && !lost.current) lastFullEpoch.current=link.linkEpoch;
      if (lost.current || (compact && link?.linkEpoch!==lastFullEpoch.current)) recover.current?.();
      if (!lost.current && link?.observationsFresh!==false) lastGood.current=performance.now();
      if (link?.status==="connected" && (link.observationAgeSeconds ?? Infinity)<1 && link.hostControl?.actions_enabled===false)
        setError(old=>old.startsWith("Stop could not be fully confirmed.") ? "" : old);
    }
  }, [robotId]);
  useEffect(() => {
    lastGood.current=-Infinity;
    lost.current=false;
    lastFullEpoch.current=undefined;
    setSnapshot(null); setError(""); setPending(null); setUnavailable(false);
  }, [robotId]);
  useEffect(() => {
    if (!robotId) return;
    const controller = new AbortController();
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout>;
    let misses = 0;
    let urgent = false;
    // One scheduler per selection. A compact joint read can wake it even
    // when the normal poll is seconds away. Never retry a command here.
    const wake = () => {
      if (controller.signal.aborted || document.hidden) return;
      if (inFlight) { urgent = true; return; }
      clearTimeout(timer);
      void poll();
    };
    const recoverSoon = () => {
      if (inFlight || urgent || controller.signal.aborted) return;
      urgent = true;
      clearTimeout(timer);
      timer = setTimeout(wake, 80);
    };
    const poll = async () => {
      if (controller.signal.aborted || document.hidden) return;
      urgent = false;
      inFlight = true;
      try { await refresh(robotId, controller.signal); }
      catch { /* refresh gates input immediately on a failed read */ }
      finally { inFlight = false; }
      if (controller.signal.aborted) return;
      misses = lost.current ? misses + 1 : 0;
      const delay = misses ? (misses <= 3 ? 90 : misses <= 10 ? 250 : 1000)
        : liveView ? 1000 : 5000;
      timer = setTimeout(poll, urgent ? 80 : delay);
    };
    recover.current = recoverSoon;
    wake();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus",wake);
    window.addEventListener("online",wake);
    return () => {
      recover.current = null;
      controller.abort(); clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus",wake);
      window.removeEventListener("online",wake);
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
    (connection?.observationsFresh ?? connection?.status === "connected") &&
    (connection?.observationAgeSeconds ?? Infinity) < 1;
  return { snapshot, connection, fresh, unavailable, error, setError, pending, run, refresh };
}

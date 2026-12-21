"use client";
import { useCallback, useEffect, useRef } from "react";
import { robotTool } from "../lib/robot-runtime";
/** Pointer/keyboard renewals share one fenced controller; release never disarms the host. */
export function useManualDrive(robotId: string | null, enabled: boolean, speed: number, onError: (error: string) => void) {
  const current = useRef({ robotId, enabled, speed, onError }); current.current = { robotId, enabled, speed, onError };
  const control = useRef({ id: "", sequence: 0, direction: "", robotId: "", inFlight: false });
  const release = useCallback(() => {
    const c = control.current;
    if (!c.direction) return;
    c.direction = "";
    // The next press starts its own request even if the previous reply is pending.
    c.inFlight = false;
    void robotTool(c.robotId, "release_robot", { controller_id: c.id, sequence: ++c.sequence }).catch(() => {});
  }, []);
  const renew = useCallback(() => {
    const c = control.current, state = current.current;
    if (!state.enabled || !c.direction || c.inFlight || state.robotId !== c.robotId) return;
    c.inFlight = true;
    const sequence = ++c.sequence;
    void robotTool(c.robotId, "drive_robot", { direction: c.direction, speed: state.speed, duration_ms: 350, controller_id: c.id, sequence })
      .catch(error => {
        // Release advances the sequence. An older reply cannot cancel a new hold.
        if (sequence !== c.sequence || !c.direction || current.current.robotId !== c.robotId) return;
        release();
        current.current.onError(String(error));
      }).finally(() => { if (sequence === c.sequence) c.inFlight = false; });
  }, [release]);
  const hold = useCallback((direction: string) => {
    const state = current.current, c = control.current;
    if (!state.enabled || !state.robotId) return;
    if (c.direction && c.direction !== direction) release();
    if (!c.id) c.id = crypto.randomUUID();
    c.robotId = state.robotId; c.direction = direction; renew();
  }, [release, renew]);
  useEffect(() => {
    const timer = setInterval(renew, 140);
    const hidden = () => { if (document.hidden) release(); };
    window.addEventListener("blur", release); document.addEventListener("visibilitychange", hidden);
    return () => { clearInterval(timer); release(); window.removeEventListener("blur", release); document.removeEventListener("visibilitychange", hidden); };
  }, [release, renew]);
  useEffect(() => { if (!enabled) release(); }, [enabled, release]);
  useEffect(() => () => release(), [robotId, release]);
  return { hold, release };
}

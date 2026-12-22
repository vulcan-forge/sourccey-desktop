"use client";
import { useCallback, useEffect, useRef } from "react";
import { robotTool } from "../lib/robot-runtime";
/** Pointer/keyboard renewals share one fenced controller; release never disarms the host. */
export function useManualDrive(robotId: string | null, enabled: boolean, speed: number, onError: (error: string) => void, epoch?: string) {
  const current = useRef({ robotId, enabled, speed, onError }); current.current = { robotId, enabled, speed, onError };
  const control = useRef({ id: "", sequence: 0, direction: "", epoch: undefined as string | undefined, robotId: "", inFlight: false, lastSend: 0, trip: null as {speed:number;deadline:number;background:boolean}|null });
  const release = useCallback(() => {
    const c = control.current;
    if (!c.direction) return;
    c.direction = "";
    c.trip = null;
    c.lastSend = 0;
    // The next press starts its own request even if the previous reply is pending.
    c.inFlight = false;
    void robotTool(c.robotId, "release_robot", { controller_id: c.id, sequence: ++c.sequence }).catch(() => {});
  }, []);
  const releaseManual=useCallback(()=>{
    if(!control.current.trip?.background)release();
  },[release]);
  const renew = useCallback(() => {
    const c = control.current, state = current.current;
    if (!state.enabled || !c.direction || state.robotId !== c.robotId) return;
    // An IPC stall or suspended window must not renew an expired hold.
    const now = performance.now();
    if ((c.lastSend && now - c.lastSend >= 300) || (c.trip && now >= c.trip.deadline)) {
      release();
      return;
    }
    if (c.inFlight) return;
    c.lastSend = now;
    c.inFlight = true;
    const sequence = ++c.sequence;
    void robotTool(c.robotId, "drive_robot", { direction: c.direction, speed: c.direction === "up" || c.direction === "down" ? 1 : c.trip?.speed ?? state.speed,
      duration_ms: c.trip ? Math.min(350,Math.max(100,Math.ceil(c.trip.deadline-now))) : 350, link_epoch: c.epoch, controller_id: c.id, sequence })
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
    if (c.direction && (c.trip || c.direction !== direction)) release();
    if (!c.id) c.id = crypto.randomUUID();
    if (!c.direction) c.epoch = epoch;
    c.robotId = state.robotId; c.direction = direction; renew();
  }, [release, renew, epoch]);
  useEffect(() => {
    // Background trips renew on the native clock after checking Windows
    // is unlocked. Do not also let a throttled interval renew those trips.
    const timer = setInterval(()=>{if(!control.current.trip?.background)renew();}, 140);
    const hidden = () => { if (document.hidden) releaseManual(); };
    window.addEventListener("blur", releaseManual); document.addEventListener("visibilitychange", hidden);
    return () => { clearInterval(timer); release(); window.removeEventListener("blur", releaseManual); document.removeEventListener("visibilitychange", hidden); };
  }, [release, releaseManual, renew]);
  useEffect(() => { if (!enabled) release(); }, [enabled, release]);
  useEffect(() => () => release(), [robotId, epoch, release]);
  function startMove(direction:string,speed:number,deadline:number,background=false){
    const c=control.current;
    if(c.direction || !current.current.enabled || !current.current.robotId)return;
    const trip={speed,deadline,background};
    c.trip=trip;
    hold(direction);
    return {active:()=>c.trip===trip,release:()=>{if(c.trip===trip)release();},
      pulse:()=>{if(c.trip===trip && background && performance.now()-c.lastSend>=120)renew();}};
  }
  return { hold, release, releaseManual, startMove, active:()=>!!control.current.direction };
}

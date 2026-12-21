"use client";
import type {SpeedControl} from "./studio-commands";
import { useImperativeHandle, useEffect, useRef, useState } from "react";

export const driveLevels = [0.8, 0.9, 1] as const;

// A new ready session accepts fresh input. A stale sample, local lock or
// failed command never resumes a held key or automatically clears the lock.
export function useDriveDefault(robot: string | null, visible: boolean, started: boolean | undefined,
  ready: boolean, setEnabled: (value:boolean)=>void) {
  const last = useRef<{robot:string} | null>(null);
  useEffect(() => {
    if (!robot || !visible || started === false) {
      last.current = null;
      setEnabled(false);
      return;
    }
    // The readiness gate releases input during a gap. Retain Enable/Disable
    // for this same robot only. Never send a Start or restore a held key.
    if (started === undefined) return;
    // A transient readiness dip gates input and releases the hold in the
    // panel. Keep the operator's preference while telemetry is still fresh.
    if (!ready) return;
    if (last.current?.robot !== robot) {
      last.current = {robot};
      setEnabled(true);
    }
  }, [robot,visible,started,ready,setEnabled]);
}

export function DriveToolbar({level,select,locked,ready,toggle,agent,startMove}:{
  startMove:SpeedControl["startMove"];
  agent?:React.Ref<SpeedControl>;
  level:number; select:(level:number)=>void; locked:boolean; ready:boolean; toggle:()=>void;
}) {
  useImperativeHandle(agent,()=>({level,select,startMove,enabled:ready&&!locked}));
  return <div className="studio-drive-tools">
    <h3>Manual controls</h3>
    <div role="group" data-drive-speed aria-label="Drive speed">
      {["Slow","Medium","Fast"].map((name,i) =>
        <button key={name} type="button" aria-pressed={level===i} title={name+" · "+driveLevels[i]?.toFixed(1)}
          onClick={()=>select(i)}>{name}</button>)}
    </div>
    <button type="button" className="studio-drive-lock" aria-label={locked?"Enable controls":"Disable controls"}
      title={locked?"Enable controls":"Disable controls"} aria-pressed={!locked}
      disabled={!ready} onClick={toggle}>
      <span>{locked?"Enable":"Disable"}</span>
    </button>
  </div>;
}

const shortcuts: Record<string, string> = {
  ArrowUp:"w", ArrowDown:"s", ArrowLeft:"a", ArrowRight:"d", PageUp:"q", PageDown:"e",
  KeyW:"w", KeyS:"s", KeyA:"a", KeyD:"d", KeyZ:"z", KeyX:"x", KeyQ:"q", KeyE:"e",
};

export function useDriveKeyboard(panel: React.RefObject<HTMLElement | null>, enabled: boolean,
  drive: (key:string, pressed:boolean)=>void) {
  useEffect(() => {
    if (!enabled) return;
    const inside = (target: EventTarget | null) => target instanceof HTMLElement &&
      panel.current?.contains(target) && !target.isContentEditable &&
      !target.closest('input,textarea,select,[role="textbox"],[role="combobox"],[role="tablist"]');
    // A disabled Start button or an unmounted control can return focus to body.
    // Only accept that fallback if the last interaction was inside the drive panel.
    let scoped = inside(document.activeElement);
    let active = "";
    const cancel = () => {
      active = "";
      drive("", false);
    };
    const track = (event: Event) => {
      scoped = inside(event.target);
      // A speed preset changes the next renewal of the same held key.
      // All other pointer interactions still release keyboard motion.
      const speed = event.target instanceof Element && event.target.closest("[data-drive-speed]");
      if (active && scoped && speed && event.type === "pointerdown") {
        // Keep focus on the pad so its blur handler cannot release this key.
        event.preventDefault();
        return;
      }
      if (!scoped || (active && event.type === "pointerdown")) cancel();
    };
    const keyId = (event: KeyboardEvent) => event.code || event.key.toLowerCase();
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey ||
          event.ctrlKey || event.metaKey || event.shiftKey || document.hidden ||
          document.querySelector('dialog[open],[aria-modal="true"]') ||
          !(inside(event.target) || (event.target === document.body && scoped))) return;
      const key = shortcuts[event.code || event.key] ??
        (/^[wasdzxqe]$/i.test(event.key) ? event.key.toLowerCase() : undefined);
      if (!key) return;
      event.preventDefault();
      if (active && active !== keyId(event)) cancel();
      active = keyId(event);
      drive(key, true);
    };
    const up = (event: KeyboardEvent) => {
      if (active && active === keyId(event)) cancel();
    };
    const hidden = () => { if (document.hidden) cancel(); };
    document.addEventListener("focusin", track, true);
    document.addEventListener("pointerdown", track, true);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up, true);
    return () => {
      document.removeEventListener("focusin", track, true);
      document.removeEventListener("pointerdown", track, true);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up, true);
      cancel();
    };
  }, [panel, enabled, drive]);
}


// Presentation only. Motion, Start and agent tools always use live readiness.
export function useLinkGrace(id:string|null, healthy:boolean) {
  const [recent,setRecent]=useState<string|null>(null);
  useEffect(()=>{
    if (!id || healthy) {setRecent(id);return;}
    const timer=setTimeout(()=>setRecent(null),2200);
    return ()=>clearTimeout(timer);
  },[id,healthy]);
  return !!id && recent===id && !healthy;
}

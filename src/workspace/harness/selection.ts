"use client";
import { useEffect, useState } from "react";
import type { HarnessVisual } from "./types";
import { visualTiming } from "./timing";

/** Keep an expiry message, but release image bytes when their retention ends. */
export function useVisualSelection() {
  const [selected, setSelected] = useState<HarnessVisual | null>(null);
  useEffect(() => {
    if (!selected || selected.unavailable) return;
    const timer = setTimeout(() => setSelected(current => current?.visualId === selected.visualId
      ? { ...current, jpegBase64: undefined, unavailable: "expired" } : current), visualTiming(selected, performance.now()).remaining * 1000);
    return () => clearTimeout(timer);
  }, [selected]);
  return [selected, setSelected] as const;
}

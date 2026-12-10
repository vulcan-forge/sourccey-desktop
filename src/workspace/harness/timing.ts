import type { HarnessVisual } from "./types";

/** Anchor server-reported age to a monotonic client clock, never a later annotation. */
export function receiveVisual(visual: HarnessVisual, now = performance.now()): HarnessVisual {
  return { ...visual, receivedAtMonotonic: now };
}

export function visualTiming(visual: HarnessVisual, now: number) {
  const elapsed = Math.max(0, now - (visual.receivedAtMonotonic ?? now)) / 1000;
  const age = Math.max(0, visual.ageSeconds ?? 0) + elapsed;
  const remaining = Math.max(0, visual.expiresAfterSeconds - age);
  const evidenceAge = typeof visual.evidenceAgeSeconds === "number" ? visual.evidenceAgeSeconds + age : null;
  return { age, remaining, evidenceAge, expired: remaining <= 0 || !!visual.unavailable };
}

"use client";
import { useSyncExternalStore } from "react";
const query = "(max-width: 768px)";
function subscribe(notify: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}
const snapshot = () => window.matchMedia(query).matches;
const serverSnapshot = () => false;
export function useMobileNavigation() {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}

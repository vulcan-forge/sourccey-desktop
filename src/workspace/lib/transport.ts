import { invoke, isTauri } from "@tauri-apps/api/core";

type WorkspaceInfo = { staging?: boolean; origin: string; endpoint: string; socketEndpoint: string };
export const desktopInfo = () => invoke<WorkspaceInfo>("workspace_info");

/** The static Tauri bundle has no Next API server. All credentials go through native IPC. */
export async function workspaceFetch(input: string, init?: RequestInit): Promise<Response> {
  if (!isTauri()) return fetch(input, init);
  const match = /^\/api\/(ai|robots|camera)\/([a-z]+)$/.exec(input);
  if (!match) throw new Error("Unknown workspace request.");
  init?.signal?.throwIfAborted();
  const operation = invoke<{ ok: boolean; data: unknown }>("workspace_request", {
    area: match[1], action: match[2],
    body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
  });
  // Cancellation still reaches the Rust adapter through the explicit cancel action.
  const result = await new Promise<{ ok: boolean; data: unknown }>((resolve, reject) => {
    const signal = init?.signal;
    const abort = () => reject(signal?.reason ?? new DOMException("Response stopped", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
  });
  return new Response(JSON.stringify(result.data), {
    status: result.ok ? 200 : 400, headers: { "Content-Type": "application/json" },
  });
}

export async function socketEndpoint(endpoint: string): Promise<string> {
  if (!isTauri()) return endpoint;
  const info = await desktopInfo();
  return endpoint === info.endpoint || endpoint === "ws://127.0.0.1:8787/ws" ? info.socketEndpoint : endpoint;
}

"use client";
import { useCallback, useEffect, useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@tauri-apps/api/core";
import { desktopInfo, workspaceFetch } from "../lib/transport";
import { robotTool } from "../lib/robot-runtime";
import { Operator } from "./operator";

export function DesktopConsole({
  id,
  name,
  more,
  subscribe,
}: {
  id: string;
  name: string;
  more: () => void;
  subscribe: (fn: (s: string) => void) => () => void;
}) {
  const [code, show] = useState("");
  const [error, fail] = useState("");
  const call = useCallback(
    (op: string, args?: Record<string, unknown>) => robotTool(id, op, args),
    [id],
  );
  const share = useCallback(async (robot: string | null) => {
    const r = await workspaceFetch("/api/robots/companion", {
      method: "POST",
      body: JSON.stringify({ robot }),
    });
    const data = await r.json();
    if (!r.ok) throw Error(data.error);
    return data.key;
  }, []);
  useEffect(() => {
    if (!code) return;
    const t = setTimeout(() => show(""), 90000);
    return () => clearTimeout(t);
  }, [code]);
  return (
    <div style={{ flex: "none", maxHeight: "65vh", overflow: "auto" }}>
      <Operator robot={name} call={call} onMore={more} subscribe={subscribe} />
      {isTauri() && (
        <div style={{ textAlign: "center", fontSize: 14, color: "#ffb27e" }}>
          <button
            onClick={async () => {
              if (
                !(await confirm(
                  "Allow localhost:3001 to view " +
                    name +
                    ", drive manually and use connected AI for text chat for one hour? Pair only your own local Vulcan app.",
                ))
              )
                return;
              try {
                fail("");
                const info = await desktopInfo();
                show(new URL(info.origin).port + ":" + (await share(id)));
              } catch (e) {
                fail(String(e));
              }
            }}
          >
            Pair web
          </button>{" "}
          ·{" "}
          <button
            onClick={() =>
              void share(null)
                .then(() => {
                  show("");
                  fail("Web access revoked.");
                })
                .catch((e) => fail(String(e)))
            }
          >
            Revoke web
          </button>
          {code && (
            <label>
              {" "}
              · One use • 90 s{" "}
              <input
                aria-label="Web pairing code"
                style={{ width: "min(360px,90%)" }}
                readOnly
                onFocus={(e) => e.target.select()}
                value={code}
              />
            </label>
          )}
          {error && <span>{error}</span>}
        </div>
      )}
    </div>
  );
}

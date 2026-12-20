"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./operator.module.css";

type Sample = {
  status: string;
  commandsEnabled: boolean;
  lastObservationAt?: number;
  observationAgeSeconds: number | null;
  hostControl?: { actions_enabled?: boolean; owner?: string | null };
  observation?: {
    cameras: { name: string; imageAvailable: boolean }[];
    telemetry: Record<string, unknown>;
  };
};
type Request = (op: string, args?: Record<string, unknown>) => Promise<unknown>;
export function intent(text: string) {
  const s = text
    .toLowerCase()
    .trim()
    .replace(/[?.!]+$/, "")
    .replace(/^(please |can you )/, "");
  if (/^(stop|stop robot|stop the robot|emergency stop)$/.test(s))
    return "stop";
  if (/^(drive|let me drive|open drive|manual control)$/.test(s))
    return "drive";
  if (
    /^(status|battery|how is my robot doing|robot status|show status|test battery)$/.test(
      s,
    )
  )
    return "status";
  if (/^(run )?(full qa|qa)$/.test(s)) return "qa";
  if (/^(test |show |show me )?(the )?lidar$/.test(s)) return "lidar";
  if (/^(show|test) (all )?cameras$/.test(s)) return "all";
  const camera = s
    .replace(/^show (me )?(the )?/, "")
    .replace(/ camera$/, "")
    .replaceAll("_", " ");
  if (/^(left|right) wrist$/.test(camera))
    return "wrist_" + camera.split(" ")[0];
  if (/^(wrist (left|right)|front (left|right|bottom))$/.test(camera))
    return camera.replace(" ", "_");
  return null;
}
function Feed({
  name,
  call,
  live,
}: {
  name: string;
  call: Request;
  live: boolean;
}) {
  const [frame, setFrame] = useState<{
    observedAt: number;
    jpegBase64: string;
  }>();
  useEffect(() => {
    if (!live) return;
    let done = false,
      timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        if (!document.hidden) {
          const data = await call("get_robot_camera", { camera: name });
          if (!done) setFrame(data as typeof frame);
        }
      } catch {
        if (!done) setFrame(undefined);
      }
      if (!done) timer = setTimeout(load, 450);
    }
    void load();
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [call, live, name]);
  const age = frame
    ? Math.max(0, Date.now() / 1000 - frame.observedAt)
    : Infinity;
  return (
    <figure>
      <figcaption>
        {name.startsWith("wrist_")
          ? name.slice(6) + " wrist"
          : name.replaceAll("_", " ")}{" "}
        ·{" "}
        {!live || !frame
          ? "No live frame"
          : (age > 1 ? "Stale · " : "") + age.toFixed(1) + " s"}
      </figcaption>
      {live && frame && (
        <img alt={name} src={"data:image/jpeg;base64," + frame.jpegBase64} />
      )}
    </figure>
  );
}
const cameras = [
  "front_left",
  "front_right",
  "front_bottom",
  "wrist_left",
  "wrist_right",
];
export function Operator({
  robot,
  call,
  subscribe,
  onMore,
}: {
  robot: string;
  call: Request;
  subscribe?: (fn: (s: string) => void) => () => void;
  onMore?: () => void;
}) {
  const [sample, setSample] = useState<Sample>();
  const [view, setView] = useState("");
  const [linkError, setLinkError] = useState("");
  const [armed, arm] = useState(false);
  const [error, fail] = useState("");
  const [stop, setStop] = useState("");
  const [draft, type] = useState("");
  const [now, tick] = useState(0);
  const [received, stamp] = useState(0);
  const expires = useRef(0);
  const control = useRef({ id: "", seq: 0, direction: "", busy: false });
  const stopping = useRef(0);
  const age = sample?.observationAgeSeconds;
  const live =
    sample?.status === "connected" &&
    age != null &&
    age * 1000 + Math.max(0, now - received) < 750;
  const host = sample?.hostControl;
  const sensors = sample?.observation?.telemetry;
  const caps = sensors?.capabilities as
    { base_ready?: boolean; lift_ready?: boolean } | undefined;
  const ready =
    live &&
    sample.commandsEnabled &&
    host?.actions_enabled === true &&
    (!host.owner || host.owner === "lan") &&
    !stop;
  const enabled = ready && armed && view === "drive";
  const release = useRef(() => {});
  useEffect(() => {
    let done = false,
      busy = false;
    const c = control.current;
    c.id = crypto.randomUUID();
    const end = () => {
      if (!c.direction) return;
      c.direction = "";
      void call("release_robot", {
        controller_id: c.id,
        sequence: ++c.seq,
      }).catch(() => fail("Release unconfirmed. Check the robot."));
    };
    release.current = end;
    const blur = () => {
      end();
      arm(false);
    };
    const poll = async () => {
      tick(Date.now());
      if (busy || document.hidden) return;
      busy = true;
      const start = Date.now();
      try {
        const result = (await call("get_robot_observations")) as {
          connection?: Sample;
          activeOperation?: string;
        };
        if (!done) {
          setLinkError("");
          const s = result.connection;
          expires.current =
            start + 750 - (s?.observationAgeSeconds ?? 1) * 1000;
          setSample(
            result.activeOperation && s ? { ...s, commandsEnabled: false } : s,
          );
          stamp(start);
          if (
            stopping.current &&
            s?.lastObservationAt &&
            s.lastObservationAt * 1000 > stopping.current &&
            s.hostControl?.actions_enabled === false &&
            s.observationAgeSeconds != null &&
            s.observationAgeSeconds < 0.75
          ) {
            stopping.current = 0;
            setStop("Actions off");
          } else if (stopping.current && start - stopping.current > 1800)
            setStop("Stop unconfirmed · use physical cutoff");
        }
      } catch (e) {
        if (!done) {
          setLinkError(String(e));
          setSample(undefined);
          blur();
          if (stopping.current)
            setStop("Stop unconfirmed · use physical cutoff");
        }
      } finally {
        busy = false;
      }
    };
    const action = (v: string) => {
      blur();
      fail("");
      if (v === "stop") {
        const at = Date.now();
        stopping.current = at;
        setStop("Stopping…");
        void call("stop_robot").catch(() => {
          if (stopping.current === at)
            setStop("Stop unconfirmed · use physical cutoff");
        });
      } else setView(v);
    };
    command.current = action;
    const remove = subscribe?.(action);
    void poll();
    const timer = setInterval(poll, 300);
    const watch = setInterval(() => {
      if (stopping.current && Date.now() - stopping.current > 1800)
        setStop("Stop unconfirmed · use physical cutoff");
    }, 250);
    const typing = (e: FocusEvent) => {
      if (
        (e.target as HTMLElement)?.closest?.(
          "input,textarea,select,[contenteditable]",
        )
      )
        blur();
    };
    document.addEventListener("focusin", typing);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", blur);
    return () => {
      done = true;
      end();
      clearInterval(watch);
      clearInterval(timer);
      remove?.();
      document.removeEventListener("focusin", typing);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", blur);
    };
  }, [call, subscribe]);
  const command = useRef<(v: string) => void>(() => {});
  useEffect(() => {
    if (!enabled) {
      release.current();
      arm(false);
      return;
    }
    const c = control.current;
    const renew = () => {
      if (!c.direction || c.busy) return;
      if (
        document.hidden ||
        !document.hasFocus() ||
        Date.now() >= expires.current
      ) {
        release.current();
        arm(false);
        return;
      }
      c.busy = true;
      void call("drive_robot", {
        controller_id: c.id,
        sequence: ++c.seq,
        direction: c.direction,
        speed: 0.2,
        duration_ms: 350,
      })
        .catch((e) => {
          release.current();
          arm(false);
          fail(String(e));
        })
        .finally(() => {
          c.busy = false;
        });
    };
    const timer = setInterval(renew, 140);
    return () => {
      clearInterval(timer);
      release.current();
    };
  }, [enabled, call]);
  const battery = sensors?.battery as
    { voltage?: number; state_of_charge?: number } | undefined;
  const scan = (
    sensors?.lidar as {
      scan?: { points?: [number, number][]; rotation_hz?: number };
    }
  )?.scan;
  const points = Array.isArray(scan?.points)
    ? scan.points.filter(
        (p) =>
          Array.isArray(p) &&
          Number.isFinite(p[0]) &&
          Number.isFinite(p[1]) &&
          p[1] > 0,
      )
    : [];
  const feeds =
    view === "all"
      ? cameras
      : cameras.includes(view)
        ? [view]
        : view === "drive"
          ? ["front_left"]
          : [];
  return (
    <section className={styles.panel} aria-label="Robot console">
      <div className={styles.row}>
        <strong>{robot}</strong>
        <span>
          {live ? "Live" : "Waiting / stale"} · Actions{" "}
          {live && host?.actions_enabled != null
            ? host.actions_enabled
              ? "on"
              : "off"
            : "unknown"}{" "}
          · Owner{" "}
          {live && host && "owner" in host ? host.owner || "none" : "unknown"}
        </span>
        <button className={styles.stop} onClick={() => command.current("stop")}>
          Stop
        </button>
      </div>
      {stop && (
        <div role="status">
          {stop}{" "}
          {stop === "Actions off" && (
            <button onClick={() => setStop("")}>Dismiss</button>
          )}
        </div>
      )}
      <div className={styles.row}>
        {["status", "wrist_left", "all", "lidar", "drive"].map((v) => (
          <button
            key={v}
            aria-pressed={view === v}
            onClick={() => command.current(view === v ? "" : v)}
          >
            {
              (
                {
                  status: "Status",
                  wrist_left: "Left wrist",
                  all: "Cameras",
                  lidar: "LiDAR",
                  drive: "Drive",
                } as Record<string, string>
              )[v]
            }
          </button>
        ))}
        {onMore && <button onClick={onMore}>Full controls</button>}
      </div>
      {view === "qa" && (
        <p>
          Run supervised QA on the v0.0.1 touchscreen. Live readings here are
          observations only.
        </p>
      )}
      {view === "status" && (
        <div>
          Battery {battery?.voltage ?? "—"} V ·{" "}
          {battery?.state_of_charge ?? "—"}% · Last sample{" "}
          {age == null
            ? "unknown"
            : (age + Math.max(0, now - received) / 1000).toFixed(1) + " s ago"}
          <details>
            <summary>Sensor readings</summary>
            <pre>{JSON.stringify(sensors ?? {}, null, 2)}</pre>
          </details>
        </div>
      )}
      {view === "lidar" && (
        <div>
          {points.length} returns · {scan?.rotation_hz ?? "—"} Hz · 6 m range ·{" "}
          {live ? "Latest observation" : "Stale"}
          <svg viewBox="-105 -105 210 210">
            {[33, 66, 100].map((r) => (
              <circle key={r} r={r} fill="none" stroke="#456" />
            ))}
            {points
              ?.slice(0, 720)
              .map(([a, d], i) =>
                d > 0 && d <= 6 ? (
                  <circle
                    key={i}
                    cx={(Math.sin((a * Math.PI) / 180) * d * 100) / 6}
                    cy={(-Math.cos((a * Math.PI) / 180) * d * 100) / 6}
                    r="1.3"
                    fill="orange"
                  />
                ) : null,
              )}
          </svg>
        </div>
      )}
      <div className={styles.feeds}>
        {feeds.map((name) => (
          <Feed key={name} name={name} live={live} call={call} />
        ))}
      </div>
      {view === "drive" && (
        <>
          <div className={styles.row}>
            <button
              disabled={!ready}
              aria-pressed={enabled}
              onClick={() => arm(!armed)}
            >
              {enabled ? "Disable controls" : "Enable controls"}
            </button>{" "}
            Hold to move · slow speed
          </div>
          <div className={styles.row}>
            {[
              "forward",
              "backward",
              "left",
              "right",
              "turn_left",
              "turn_right",
              "up",
              "down",
            ].map((dir) => (
              <button
                key={dir}
                disabled={
                  !enabled ||
                  !(["up", "down"].includes(dir)
                    ? caps?.lift_ready
                    : caps?.base_ready)
                }
                onPointerDown={(e) => {
                  if (
                    e.button !== 0 ||
                    !e.isPrimary ||
                    control.current.direction
                  )
                    return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  control.current.direction = dir;
                }}
                onLostPointerCapture={() => release.current()}
                onPointerCancel={() => release.current()}
                onPointerUp={() => release.current()}
                onBlur={() => release.current()}
              >
                {dir.replace("_", " ")}
              </button>
            ))}
          </div>
        </>
      )}
      {linkError && <p role="alert">{linkError}</p>}
      {error && <p role="alert">{error}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const v = intent(draft);
          if (v) {
            command.current(v);
            type("");
          } else
            fail(
              "Try “show the left wrist”, “status”, “let me drive” or “stop”.",
            );
        }}
      >
        <input
          aria-label="Local robot command"
          placeholder="Local command · Show the left wrist"
          value={draft}
          onFocus={() => {
            release.current();
            arm(false);
          }}
          onChange={(e) => type(e.target.value)}
        />
        <button>Run</button>
      </form>
    </section>
  );
}

"use client";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Battery,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  House,
  Settings2,
  ShieldCheck,
  Square,
  Thermometer,
  Unplug,
  Wifi,
  X,
  Zap,
} from "@/workspace/components/icons";
import type { useRobotWorkspace } from "@/workspace/hooks/use-robot-workspace";
export function RobotDetails({
  w,
}: {
  w: ReturnType<typeof useRobotWorkspace>;
}) {
  return (
    <>
      {" "}
      {w.rightOpen && w.selected && (
        <>
          <button
            className="scrim details-scrim"
            aria-label="Close robot details backdrop"
            onClick={() => w.setRightOpen(false)}
          />
          <aside className="robot-details" aria-label="Robot details panel">
            <header>
              <div>
                <Settings2 size={17} />
                <strong>Robot details</strong>
              </div>
              <button
                className="icon-button"
                aria-label="Close robot details"
                onClick={() => w.setRightOpen(false)}
              >
                <X size={19} />
              </button>
            </header>
            <div className="details-scroll">
              <div className="details-robot">
                <div className="details-avatar">
                  <Bot size={32} strokeWidth={1.3} />
                  <span className={`status-dot ${w.ready ? "online" : ""}`} />
                </div>
                <h2>{w.active?.name}</h2>
                <p>{w.active?.model}</p>
                <span className="simulation-badge">
                  {w.mode === "simulator" ? "Simulator" : "Local robot"}
                </span>
              </div>
              <div className="section-heading">
                <span>
                  {w.active?.readOnly ? "Reported telemetry" : "Live telemetry"}
                </span>
                <span className={`live-label ${w.stale ? "stale" : ""}`}>
                  <span className="status-dot online" />
                  {w.stale ? "STALE" : w.active?.readOnly ? "REPORTED" : "LIVE"}
                </span>
              </div>
              <div className="telemetry-grid">
                <div>
                  <Battery size={17} />
                  <span>Battery</span>
                  <strong>
                    {w.active?.battery ?? "—"}
                    <small>%</small>
                  </strong>
                  <div className="battery-track">
                    <i
                      style={{
                        width: `${Math.max(0, Math.min(100, w.active?.battery || 0))}%`,
                      }}
                    />
                  </div>
                </div>
                <div>
                  <Zap size={17} />
                  <span>Latency</span>
                  <strong>
                    {w.active?.latency ?? "—"}
                    <small>ms</small>
                  </strong>
                </div>
                <div>
                  <Thermometer size={17} />
                  <span>Temperature</span>
                  <strong>
                    {w.active?.temperature ?? "—"}
                    <small>°C</small>
                  </strong>
                </div>
                <div>
                  <Wifi size={17} />
                  <span>Signal</span>
                  <strong>
                    {w.active?.signal ?? "—"}
                    <small>%</small>
                  </strong>
                </div>
              </div>
              <button
                className="controls-toggle"
                aria-label="Toggle manual controls"
                aria-expanded={w.controls}
                disabled={w.active?.readOnly}
                onClick={() => w.setControls((v) => !v)}
              >
                <span>
                  <Settings2 size={16} />
                  {w.active?.readOnly
                    ? "Read-only connection"
                    : "Manual controls"}
                </span>
                <ChevronDown size={16} />
              </button>
              {w.controls && (
                <div className="manual-controls">
                  <p>
                    {w.mode === "simulator"
                      ? "Simulator commands only"
                      : "One command per click"}
                  </p>
                  <div className="dpad">
                    <button
                      aria-label="Move forward"
                      disabled={!w.canControl || w.isStopped || w.pending}
                      onClick={() => w.request("command", "forward")}
                    >
                      <ArrowUp size={20} />
                    </button>
                    <button
                      aria-label="Turn left"
                      disabled={!w.canControl || w.isStopped || w.pending}
                      onClick={() => w.request("command", "left")}
                    >
                      <ArrowLeft size={20} />
                    </button>
                    <button
                      aria-label="Return home"
                      disabled={!w.canControl || w.isStopped || w.pending}
                      onClick={() => w.request("command", "home")}
                    >
                      <House size={18} />
                    </button>
                    <button
                      aria-label="Turn right"
                      disabled={!w.canControl || w.isStopped || w.pending}
                      onClick={() => w.request("command", "right")}
                    >
                      <ArrowRight size={20} />
                    </button>
                    <button
                      aria-label="Move backward"
                      disabled={!w.canControl || w.isStopped || w.pending}
                      onClick={() => w.request("command", "backward")}
                    >
                      <ArrowDown size={20} />
                    </button>
                  </div>
                </div>
              )}
              {w.isStopped && (
                <button
                  className="resume-button"
                  disabled={!w.canControl || w.pending}
                  onClick={() => w.request("command", "resume")}
                >
                  <Check size={16} />
                  Resume simulator
                </button>
              )}
              <button
                className="details-system-check"
                disabled={!w.canControl || w.pending || !w.chat}
                onClick={() => w.request("command", "inspect")}
              >
                <Activity size={16} />
                System check
                <ChevronRight size={15} />
              </button>
              <button
                className="stop-button"
                disabled={
                  w.active?.readOnly ||
                  w.transport !== "online" ||
                  !w.connected.includes(w.selected!)
                }
                onClick={w.stop}
              >
                <Square size={12} fill="currentColor" />
                Stop robot
              </button>
            </div>
            <footer>
              <span>
                <ShieldCheck size={13} />
                {w.mode === "simulator"
                  ? "Local simulator session"
                  : "Read-only bridge connection"}
              </span>
              <button onClick={w.disconnect}>
                <Unplug size={14} />
                Disconnect robot
              </button>
            </footer>
          </aside>
        </>
      )}
    </>
  );
}

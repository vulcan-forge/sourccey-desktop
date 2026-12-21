import { Zap } from "lucide-react";
import type { AISelection, ModelInfo } from "@/workspace/lib/ai";

export function modelName(name: string) {
  return name.replace(/^gpt-(\d+(?:\.\d+)?)-astra\b/i, "GPT-$1 Astra");
}

export function effortName(level?: string) {
  if (!level) return "";
  return level === "xhigh" ? "Extra high" : level.charAt(0).toUpperCase() + level.slice(1);
}

export function modelChoice(model: ModelInfo, current?: AISelection | null): AISelection {
  const same = current?.provider === "codex" && current.model === model.id;
  const effort = same && current.effort && model.efforts?.includes(current.effort)
    ? current.effort : model.defaultEffort || undefined;
  return { provider: "codex", model: model.id, effort, fast: !!(model.supportsFast && same && current.fast) };
}

export function ModelControls({ model, value, change, apply, disabled }: {
  model: ModelInfo;
  value: AISelection;
  change: (settings: AISelection) => void;
  apply: () => void;
  disabled: boolean;
}) {
  return (
    <div className="codex-controls">
      <div className="codex-settings-title">
        <strong>{modelName(model.name)}</strong>
        <button type="button" disabled={disabled} onClick={apply}>Apply</button>
      </div>
      {!!model.efforts?.length && (
        <label>Reasoning effort
          <select value={value.effort} disabled={disabled}
            onChange={e => change({ ...value, effort: e.target.value })}>
            {model.efforts.map(level =>
              <option key={level} value={level}>{effortName(level)}{level === model.defaultEffort ? " (default)" : ""}</option>)}
          </select>
        </label>
      )}
      {model.supportsFast && (
        <div className="codex-fast">
          <div><span><Zap size={15} aria-hidden /> Fast mode</span>
            <small>Faster responses use more of your plan.</small>
          </div>
          <button type="button" role="switch" aria-label="Fast mode" aria-checked={!!value.fast}
            disabled={disabled} onClick={() => change({ ...value, fast: !value.fast })}>
            {value.fast ? "On" : "Off"}
          </button>
        </div>
      )}
    </div>
  );
}

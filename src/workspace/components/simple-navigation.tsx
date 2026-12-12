"use client";
import { Bot, BrainCircuit, Settings2 } from "lucide-react";
export function SimpleNavigation({
  onLLMs,
  onRobots,
  onSettings,
}: {
  onLLMs: () => void;
  onRobots: () => void;
  onSettings: () => void;
}) {
  return (
    <div className="simple-navigation">
      <nav aria-label="Workspace sections">
        <button onClick={onLLMs}>
          <BrainCircuit size={19} />
          <span>Agents</span>
        </button>
        <button onClick={onRobots}>
          <Bot size={19} />
          <span>Robots</span>
        </button>
      </nav>
      <div className="simple-navigation-bottom">
        <button onClick={onSettings}>
          <Settings2 size={19} />
          <span>Settings</span>
        </button>
      </div>
    </div>
  );
}

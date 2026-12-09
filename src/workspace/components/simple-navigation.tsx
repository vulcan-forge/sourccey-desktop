"use client";
import { Bot, BrainCircuit, Settings2 } from "lucide-react";
import { BackButton } from "./back-button";
export function SimpleNavigation({
  onClose,
  onLLMs,
  onRobots,
  onSettings,
}: {
  onClose: () => void;
  onLLMs: () => void;
  onRobots: () => void;
  onSettings: () => void;
}) {
  return (
    <div className="simple-navigation">
      <div className="simple-navigation-header">
        <BackButton label="Close sidebar" onClick={onClose} />
      </div>
      <nav aria-label="Workspace sections">
        <button onClick={onLLMs}>
          <BrainCircuit size={19} />
          <span>LLMs</span>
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

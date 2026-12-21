import { Cpu } from "lucide-react";
import Image from "next/image";
import type { AIProviderId } from "@/workspace/lib/ai";

const marks: Record<AIProviderId, string> = {
  local: "",
  codex: "codex-white",
  claude: "claude",
  grok: "grok",
  antigravity: "antigravity",
};

export function AgentLogo({ provider, size = 24 }: { provider: AIProviderId; size?: number }) {
  if (provider === "local") return <Cpu size={size} aria-hidden="true" className="agent-logo" />;
  if (!Object.hasOwn(marks, provider)) return null;
  return (
    <Image
      unoptimized
      src={"/brand/agents/" + marks[provider] + ".svg"}
      width={size}
      height={size}
      className="agent-logo"
      alt=""
      aria-hidden="true"
    />
  );
}

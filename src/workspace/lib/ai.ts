export type AIProviderId = "openrouter" | "chatgpt" | "claude" | "grok" | "gemini" | "local";
export type AISelection = { provider: AIProviderId; model: string };
export type ConnectedProvider = AISelection & {
  models: { id: string; name: string }[];
  status?: "connected" | "attention";
  error?: string | null;
};
export type AIConnection = AISelection & {
  connected: true;
  connections: ConnectedProvider[];
  tools: string[];
};
export type AIReply = {
  message: string;
  tools: { name: string; result: unknown }[];
};
export const aiProviders = [
  { id: "local", name: "Local", detail: "Ollama runtime", available: true },
] as const;

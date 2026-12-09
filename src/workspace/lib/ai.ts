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
  { id: "openrouter", name: "OpenRouter", detail: "Your OpenRouter API account", available: true },
  { id: "local", name: "Local", detail: "Ollama runtime", available: true },
  { id: "claude", name: "Claude Code", detail: "Existing official client sign-in", available: true },
  {
    id: "chatgpt",
    name: "ChatGPT",
    detail: "Partner integration",
    available: false,
  },
  { id: "grok", name: "Grok", detail: "xAI API", available: true },
  {
    id: "gemini",
    name: "Gemini",
    detail: "Google Gemini API",
    available: true,
  },
] as const;

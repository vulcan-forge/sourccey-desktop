export type AIProviderId = "chatgpt" | "claude" | "grok" | "gemini" | "local";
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
  {
    id: "chatgpt",
    name: "ChatGPT",
    detail: "Partner integration",
    available: false,
  },
  { id: "claude", name: "Claude", detail: "API integration", available: false },
  { id: "grok", name: "Grok", detail: "xAI API", available: true },
  {
    id: "gemini",
    name: "Gemini",
    detail: "Google Gemini API",
    available: true,
  },
  { id: "local", name: "Local", detail: "Ollama runtime", available: true },
] as const;

export type AIProviderId = 'codex' | 'claude' | 'grok' | 'antigravity' | 'local';
export type AISelection = { provider: AIProviderId; model: string; effort?: string; fast?: boolean };
export type ModelInfo = {
    id: string;
    name: string;
    efforts?: string[];
    defaultEffort?: string;
    supportsFast?: boolean;
    recommended?: boolean;
};
export type ConnectedProvider = AISelection & {
    models: ModelInfo[];
    status?: 'connected' | 'attention';
    error?: string | null;
};
export type AIConnection = AISelection & {
    connected: true;
    connections: ConnectedProvider[];
    tools: string[];
};
export type AIReply = {
  usage?:{input:number;output:number};
  summaries?: string[];
    message: string;
    tools: { name: string; result: unknown }[];
};
export const aiProviders = [
    { id: 'codex', name: 'Codex', detail: 'OpenAI Codex CLI', available: true },
    { id: 'claude', name: 'Claude Code', detail: 'Anthropic Claude Code CLI', available: true },
    { id: 'grok', name: 'Grok Build', detail: 'Grok Build SDK', available: true },
    { id: 'antigravity', name: 'Google Antigravity', detail: 'Antigravity CLI', available: true },
  { id: "local", name: "Local model", detail: "On your computer", available: true },
] as const;

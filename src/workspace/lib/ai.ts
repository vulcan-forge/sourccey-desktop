export type AIProviderId = 'codex' | 'claude';
export type AISelection = { provider: AIProviderId; model: string };
export type ConnectedProvider = AISelection & {
    models: { id: string; name: string }[];
    status?: 'connected' | 'attention';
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
    { id: 'codex', name: 'Codex', detail: 'OpenAI Codex CLI', available: true },
    { id: 'claude', name: 'Claude Code', detail: 'Anthropic Claude Code CLI', available: true },
] as const;

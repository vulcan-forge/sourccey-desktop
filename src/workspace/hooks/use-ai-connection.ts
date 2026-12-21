'use client';
import { savedModel, type LocalChoice } from '../components/local-agent';
import { workspaceFetch } from '@/workspace/lib/transport';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AIConnection, AIReply, AIProviderId, AISelection } from '@/workspace/lib/ai';

export function useAIConnection() {
    const [checkingAgents,setCheckingAgents]=useState(true);
    const [connection, setConnection] = useState<AIConnection | null>(null);
    const [busy, setBusy] = useState(false);
    const [pending, setPending] = useState(false);
    const [stopping, setStopping] = useState(false);
    const activeRequest = useRef<string | null>(null);
    const [error, setError] = useState('');
    const chatAbort = useRef<AbortController | null>(null);
    const generation = useRef(0);
    const revision = useRef(0);
    const invalidate = useCallback(() => {
        generation.current++;
        chatAbort.current?.abort();
    }, []);
    const call = useCallback(async (action: string, body?: unknown) => {
        const response = await workspaceFetch(`/api/ai/${action}`, {
            method: body === undefined ? 'GET' : 'POST',
            credentials: 'same-origin',
            headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'x-vulcan-request': '1' },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(action === 'connect' ? 125000 : action === 'cancel' ? 5000 : 22000),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'AI connection failed.');
        return data;
    }, []);
    useEffect(() => {
        let live = true;
        const loadedRevision = revision.current;
        // Save only the explicitly chosen provider IDs. Every launch checks
        // their current official CLI login before advertising availability.
        async function restore() {
            let current = await call('connection');
            if (!live || loadedRevision !== revision.current) return current;
            if (current.connected) setConnection(current);
            const saved = localStorage.getItem('vulcan.desktop.agents');
            if (saved === null) return current.connected ? current : call('discover', {});
            for (const provider of saved.split(',')) {
                if (!live || loadedRevision !== revision.current) break;
                if (current.connections?.some((c:AISelection)=>c.provider===provider)) continue;
                if (provider === 'local') {
                    try {
                        const { port, model } = JSON.parse(localStorage.getItem(savedModel) ?? '{}');
                        current = await call('connect', { provider, port, model });
                    } catch { /* Server offline. Allow manual reconnection. */ }
                } else if (provider === 'codex' || provider === 'claude' || provider === 'grok' || provider === 'antigravity') {
                    try {
                        current = await call('connect', { provider });
                        if (provider === 'codex') {
                            const savedChoice = localStorage.getItem('vulcan.desktop.codexDefault');
                            if (savedChoice) {
                                const { model, effort, fast } = JSON.parse(savedChoice);
                                current = await call('default', { provider, model, effort, fast });
                            }
                        }
                    } catch {
                        /* CLI unavailable */
                    }
                }
                if (live && loadedRevision === revision.current && current.connected) setConnection(current);
            }
            return current;
        }
        void restore()
            .then((data) => {
                if (live && loadedRevision === revision.current) setConnection(data.connected ? data : null);
            })
            .catch(() => {})
            .finally(()=>{ if(live) setCheckingAgents(false); });
        return () => {
            live = false;
            invalidate();
        };
    }, [call, invalidate]);
    const remember = (data: AIConnection) => {
        const ids = (data.connections || []).map((c) => c.provider).filter((id) => id !== data.provider);
        if (data.connected) ids.push(data.provider);
        localStorage.setItem('vulcan.desktop.agents', ids.join(','));
    };
    const connectProvider = async (provider: AIProviderId, choice?: LocalChoice) => {
        revision.current++;
        setBusy(true);
        setError('');
        try {
            const data = await call('connect', { provider, ...choice });
            if (!data.connected) throw new Error('The provider did not confirm a connection.');
            if (choice) localStorage.setItem(savedModel, JSON.stringify(choice));
            remember(data);
            setConnection(data);
            return data as AIConnection;
        } catch (error) {
            setError(error instanceof Error ? error.message : 'Could not connect.');
            return false;
        } finally {
            setBusy(false);
        }
    };
    const disconnect = async (provider: AIProviderId) => {
        revision.current++;
        setBusy(true);
        setError('');
        try {
            const data = await call('disconnect', { provider });
            if (provider === 'local') localStorage.removeItem(savedModel);
            if (provider === 'codex') localStorage.removeItem('vulcan.desktop.codexDefault');
            remember(data);
            setConnection(data.connected ? data : null);
            invalidate();
            setPending(false);
        } catch {
            setError('Could not disconnect. Try again.');
        } finally {
            setBusy(false);
        }
    };
    const setDefault = async (selection: AISelection) => {
        revision.current++;
        setBusy(true);
        setError('');
        try {
            const data = await call('default', selection);
            if (selection.provider === 'codex') localStorage.setItem('vulcan.desktop.codexDefault', JSON.stringify(selection));
            remember(data);
            setConnection(data);
            return true;
        } catch (error) {
            setError(error instanceof Error ? error.message : 'Could not save default.');
            return false;
        } finally {
            setBusy(false);
        }
    };
    const stop = async () => {
        const requestId = activeRequest.current;
        if (!requestId || stopping) return;
        invalidate();
        setStopping(true);
        try {
            await call('cancel', { requestId });
        } catch {
            setError('Stopped waiting. The provider request may still be running.');
        } finally {
            activeRequest.current = null;
            setPending(false);
            setStopping(false);
        }
    };
    const refreshProvider = async (provider: AIProviderId) => {
        revision.current++;
        setBusy(true);
        setError('');
        try {
            const data = await call('refresh', { provider });
            remember(data);
            setConnection(data);
            return true;
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not refresh models.');
            return false;
        } finally {
            setBusy(false);
        }
    };
    const send = async (
        messages: { role: 'user' | 'assistant'; content: string }[],
        selection: AISelection,
        toolsEnabled = true,
        studioRobot?: string,
        studioContext?: unknown
    ): Promise<AIReply> => {
        const version = generation.current;
        const requestId = crypto.randomUUID();
        activeRequest.current = requestId;
        const controller = new AbortController();
        chatAbort.current = controller;
        setPending(true);
        setError('');
        try {
            const response = await workspaceFetch('/api/ai/chat', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/json',
                    'x-vulcan-request': '1',
                },
                body: JSON.stringify({
                    messages: messages.slice(-24),
                    ...selection,
                    toolsEnabled,
                    studioContext: toolsEnabled ? studioContext : undefined,
                    studioRobot: toolsEnabled ? studioRobot : undefined,
                    requestId,
                }),
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(365000)]),
            });
            const data = await response.json();
            if (version !== generation.current) throw new DOMException('Response stopped.', 'AbortError');
            if (!response.ok) throw new Error(data.error || 'The model could not reply.');
            if (typeof data.message !== 'string' || !Array.isArray(data.tools)) throw new Error('The model returned an invalid response.');
            return data;
        } finally {
            if (version === generation.current) {
                setPending(false);
                activeRequest.current = null;
            }
        }
    };
    const reload = async () => {
        const response = await workspaceFetch('/api/ai/connection');
        if (response.ok) {
            const data = await response.json();
            remember(data);
            setConnection(data.connected ? data : null);
        }
    };
    return {
        connection,
        reload,
        checkingAgents,
        connections: connection?.connections || [],
        busy,
        pending,
        stopping,
        error,
        setError,

        connectProvider,
        disconnect,
        stop,
        refreshProvider,
        setDefault,
        send,
    };
}

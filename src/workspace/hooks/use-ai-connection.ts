'use client';
import { workspaceFetch } from '@/workspace/lib/transport';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AIConnection, AIReply, AIProviderId, AISelection } from '@/workspace/lib/ai';

export function useAIConnection() {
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
            if (current.connected || !live) return current;
            const saved = localStorage.getItem('vulcan.desktop.agents');
            if (saved === null) return call('discover');
            for (const provider of saved.split(',')) {
                if (!live || loadedRevision !== revision.current) break;
                if (provider === 'codex' || provider === 'claude') {
                    try {
                        current = await call('connect', { provider });
                    } catch {
                        /* CLI unavailable */
                    }
                }
            }
            return current;
        }
        void restore()
            .then((data) => {
                if (live && loadedRevision === revision.current) setConnection(data.connected ? data : null);
            })
            .catch(() => {});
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
    const connectProvider = async (provider: AIProviderId) => {
        revision.current++;
        setBusy(true);
        setError('');
        try {
            const data = await call('connect', { provider });
            if (!data.connected) throw new Error('The provider did not confirm a connection.');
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
        toolsEnabled = true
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

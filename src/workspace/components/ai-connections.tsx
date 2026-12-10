'use client';
import { BrainCircuit, Check, ChevronRight, Cpu, RefreshCw, Unplug } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ConnectionLayout } from './connection-layout';
import { LocalModelSetup } from './local-model-setup';
import { BackButton } from './back-button';
import type { useAIConnection } from '@/workspace/hooks/use-ai-connection';
import type { AIConnection, AIProviderId } from '@/workspace/lib/ai';
type AI = ReturnType<typeof useAIConnection>;
export function AIConnections({
    ai,
    open,
    onClose,
    onConnected,
    onModels,
}: {
    ai: AI;
    open: boolean;
    onClose: () => void;
    onConnected: (connection: AIConnection) => void;
    onModels: (provider: AIProviderId) => void;
    initialProvider?: AIProviderId;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [notice, setNotice] = useState('');
    const [refreshing, setRefreshing] = useState(false);
    const local = ai.connections.find((c) => c.provider === 'local');
    const locked = ai.busy || ai.pending;
    useEffect(() => {
        if (open) dialog.current?.showModal();
        else dialog.current?.close();
    }, [open]);
    const dismiss = () => {
        setNotice('');
        ai.setError('');
        dialog.current?.close();
        onClose();
    };
    const connect = async (model: string) => {
        const connection = await ai.connectProvider('local', undefined, model);
        if (connection) {
            dialog.current?.close();
            onConnected(connection);
            onClose();
        }
    };
    const refresh = async () => {
        setRefreshing(true);
        setNotice('');
        if (await ai.refreshProvider('local')) setNotice('Local models updated.');
        setRefreshing(false);
    };
    return (
        <dialog
            ref={dialog}
            className="ai-dialog ai-manager-dialog"
            aria-labelledby="ai-title"
            onCancel={(e) => {
                if (ai.busy) e.preventDefault();
                else dismiss();
            }}
            onKeyDown={(e) => {
                if (e.key === 'Escape') e.stopPropagation();
            }}
        >
            <div className="ai-dialog-heading panel-heading">
                <BackButton label="Close AI connections" disabled={ai.busy} onClick={dismiss} />
                <div>
                    <BrainCircuit size={19} />
                    <h2 id="ai-title">LLM connection</h2>
                </div>
            </div>
            <div className="ai-dialog-content">
                <ConnectionLayout label="Local models" icon={<Cpu size={16} />}>
                    <p className="connection-caption">Ollama · On this computer</p>
                    {local ? (
                        <section className="provider-connections" aria-label="Connected providers">
                            <article className={`provider-card ${local.status === 'attention' ? 'needs-attention' : ''}`}>
                                <div className="provider-card-header">
                                    <Check size={18} />
                                    <div>
                                        <strong>Local</strong>
                                        <span>
                                            {local.status === 'attention' ? 'Check connection' : 'Connected'} · {local.models.length}{' '}
                                            {local.models.length === 1 ? 'model' : 'models'}
                                        </span>
                                    </div>
                                </div>
                                <p className="provider-card-model">
                                    {local.models.find((m) => m.id === ai.connection?.model)?.name || local.model}
                                </p>
                                {local.error && <p className="provider-card-error">{local.error}</p>}
                                <div className="provider-card-actions">
                                    <button
                                        aria-label="Browse Local models"
                                        disabled={locked}
                                        onClick={() => {
                                            dismiss();
                                            onModels('local');
                                        }}
                                    >
                                        Models
                                        <ChevronRight size={12} />
                                    </button>
                                    <button aria-label="Refresh Local models" disabled={locked || refreshing} onClick={() => void refresh()}>
                                        <RefreshCw size={13} className={refreshing ? 'refresh-spin' : ''} />
                                        Refresh
                                    </button>
                                    <button
                                        className="disconnect-provider"
                                        aria-label="Disconnect Local"
                                        title="Disconnect Local"
                                        disabled={locked}
                                        onClick={() => void ai.disconnect('local')}
                                    >
                                        <Unplug size={13} />
                                    </button>
                                </div>
                            </article>
                        </section>
                    ) : (
                        open && <LocalModelSetup ai={ai} onConnect={connect} />
                    )}
                    {notice && (
                        <p className="provider-note" role="status">
                            {notice}
                        </p>
                    )}
                    {ai.error && (
                        <p className="provider-error" role="alert">
                            {ai.error}
                        </p>
                    )}
                </ConnectionLayout>
            </div>
        </dialog>
    );
}

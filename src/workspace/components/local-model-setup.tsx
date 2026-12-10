'use client';
import { RefreshCw, ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';

import type { useAIConnection } from '@/workspace/hooks/use-ai-connection';
type AI = ReturnType<typeof useAIConnection>;
type Catalog = {
    status: 'checking' | 'ready' | 'offline';
    models: { id: string; name: string }[];
};
export function LocalModelSetup({ ai, onConnect }: { ai: AI; onConnect: (model: string) => Promise<void> }) {
    const [catalog, setCatalog] = useState<Catalog>({
        status: 'checking',
        models: [],
    });
    const [attempt, setAttempt] = useState(0),
        [selected, setSelected] = useState('');
    const { listLocalModels } = ai;
    const openHelp = (event: React.MouseEvent<HTMLAnchorElement>) => {
        if (isTauri()) {
            event.preventDefault();
            const url = event.currentTarget.href;
            void openUrl(url).catch(() => ai.setError(`Open ${url} in your browser to continue setup.`));
        }
    };
    useEffect(() => {
        let live = true;
        listLocalModels()
            .then((models) => {
                if (live) {
                    setCatalog({ status: 'ready', models });
                    setSelected((current) => (models.some((m) => m.id === current) ? current : ''));
                }
            })
            .catch(() => {
                if (live) setCatalog({ status: 'offline', models: [] });
            });
        return () => {
            live = false;
        };
    }, [listLocalModels, attempt]);
    const retry = () => {
        setCatalog({ status: 'checking', models: [] });
        setAttempt((value) => value + 1);
    };
    const links = (
        <div className="local-setup-links">
            <a href="https://ollama.com/download" target="_blank" rel="noreferrer" onClick={openHelp}>
                Get Ollama
                <ExternalLink size={13} />
            </a>
            <a href="https://docs.ollama.com/quickstart" target="_blank" rel="noreferrer" onClick={openHelp}>
                Setup guide
                <ExternalLink size={13} />
            </a>
        </div>
    );
    const disabled = ai.busy || ai.pending;
    return (
        <section className="local-model-setup" aria-label="Local model setup">
            {catalog.status === 'checking' ? (
                <p className="local-model-status" role="status">
                    <RefreshCw size={16} className="refresh-spin" />
                    Checking Ollama…
                </p>
            ) : catalog.status === 'offline' ? (
                <div className="local-model-empty">
                    <h3>Ollama is offline</h3>
                    <p>Open Ollama, then check again.</p>
                    {links}
                </div>
            ) : catalog.models.length === 0 ? (
                <div className="local-model-empty">
                    <h3>No models yet</h3>
                    <p>Add a model with tool support in Ollama.</p>
                    {links}
                </div>
            ) : (
                <>
                    <fieldset className="local-model-options" disabled={disabled}>
                        <legend>Choose a model</legend>
                        {catalog.models.map((model) => (
                            <label className={`local-model-option ${selected === model.id ? 'is-selected' : ''}`} key={model.id}>
                                <input
                                    type="radio"
                                    aria-label={model.name}
                                    name="local-model"
                                    value={model.id}
                                    checked={selected === model.id}
                                    onChange={() => setSelected(model.id)}
                                />
                                <span>
                                    <strong>{model.name}</strong>
                                    <small>Tool support</small>
                                </span>
                            </label>
                        ))}
                    </fieldset>
                    <button
                        className="provider-connect discover-button"
                        disabled={disabled || !selected}
                        onClick={() => void onConnect(selected)}
                    >
                        {ai.busy ? 'Loading model…' : 'Connect model'}
                    </button>
                    {ai.busy && (
                        <p className="provider-note" role="status">
                            Loading {selected}…
                        </p>
                    )}
                </>
            )}
            {catalog.status !== 'checking' && (
                <button className="local-model-retry" disabled={disabled} onClick={retry}>
                    <RefreshCw size={14} />
                    {catalog.models.length ? 'Refresh models' : 'Check again'}
                </button>
            )}
        </section>
    );
}

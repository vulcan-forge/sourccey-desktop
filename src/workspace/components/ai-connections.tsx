'use client';
import { useState, useRef, useEffect } from 'react';
import { DeviceSignIn } from './device-sign-in';
import { ArrowUpRight, Check, Copy, Terminal } from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { aiProviders, type AIConnection, type AIProviderId } from '@/workspace/lib/ai';
import { workspaceFetch } from '@/workspace/lib/transport';
import type { useAIConnection } from '@/workspace/hooks/use-ai-connection';
import { BackButton } from './back-button';

async function call(action: string, body: unknown = {}) {
    const response = await workspaceFetch('/api/ai/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error);
    return data;
}
type Job = { id: string; request: { provider: AIProviderId; toolsEnabled: boolean; messages: { role: string; content: string }[] } };
const site = process.env.NEXT_PUBLIC_VULCAN_SITE || 'https://vulcanrobotics.ai';
export function AIConnections({
    ai,
    open,
    onClose,
    onConnected,
}: {
    ai: ReturnType<typeof useAIConnection>;
    open: boolean;
    onClose: () => void;
    onConnected: (c: AIConnection) => void;
    initialProvider?: AIProviderId;
    onModels: (id: AIProviderId) => void;
}) {
    const [copied, setCopied] = useState<AIProviderId | null>(null);
    const ref = useRef<HTMLDialogElement>(null),
        review = useRef<HTMLDialogElement>(null);
    const [status, setStatus] = useState<{ paid: boolean; remaining: number; recent: number; device: string } | null>(null);
    const [remote, setRemote] = useState(false),
        [job, setJob] = useState<Job | null>(null);
    const [busy, setBusy] = useState(false),
        [error, setError] = useState('');
    const locked = ai.busy || ai.pending || busy;
    useEffect(() => {
        if (open) ref.current?.showModal();
        else ref.current?.close();
    }, [open]);
    useEffect(() => {
        if (job) review.current?.showModal();
        else review.current?.close();
    }, [job]);
    useEffect(() => {
        if (locked) return;
        const refresh = () =>
            void call('status')
                .then((data) => {
                    setStatus(data);
                    setRemote(Boolean(data.device) && localStorage.getItem('vulcan.desktop.share') === data.device);
                })
                .catch((e) => {
                    setStatus(null);
                    if (String(e).includes('keyring')) setError(String(e));
                });
        refresh();
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [locked, open]);
    useEffect(() => {
        if (!remote || locked || !status || job || !ai.connection) return;
        let live = true;
        let timer: ReturnType<typeof setTimeout>;
        async function poll() {
            try {
                const next = await call('poll', { enabled: true });
                if (!live) {
                    if (next.id) await call('reply', { id: next.id });
                    return;
                }
                if (next.id) {
                    setJob(next);
                    return;
                }
                timer = setTimeout(poll, 4000);
            } catch (e) {
                if (live) {
                    setError(String(e));
                    timer = setTimeout(poll, 10000);
                }
            }
        }
        void poll();
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [remote, status, job, locked, ai.connection]);
    async function handle(approved: boolean) {
        if (!job || busy) return;
        setBusy(true);
        let message;
        try {
            if (approved) message = (await call('chat', { ...job.request, remote: true, requestId: job.id })).message;
        } catch (e) {
            setError(String(e));
        }
        try {
            await call('reply', { id: job.id, message });
        } catch (e) {
            setError(String(e));
        }
        setJob(null);
        setBusy(false);
    }
    async function link(action: string, code?: FormDataEntryValue | null) {
        setBusy(true);
        setError('');
        setRemote(false);
        try {
            await call(action, { code });
            localStorage.removeItem('vulcan.desktop.share');
            setStatus(null);
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    }
    return (
        <>
            <dialog ref={ref} className="ai-dialog" aria-label="Desktop agents" onCancel={onClose}>
                <div className="ai-dialog-heading">
                    <div>
                        <BackButton label="Close AI connections" onClick={onClose} />
                        <h2>Desktop agents</h2>
                    </div>
                </div>
                <div className="ai-dialog-content agent-settings">
                    <p>Run the sign-in command in your terminal, then connect here. Your own plan and usage limits apply.</p>
                    {aiProviders.map((p) => {
                        const command = p.id === 'codex' ? 'codex login' : 'claude auth login';
                        const linked = ai.connections.some((c) => c.provider === p.id);
                        return (
                            <section key={p.id} className="agent-option">
                                <Terminal size={20} aria-hidden="true" />
                                <div>
                                    <strong>{p.name}</strong>
                                    <button
                                        className="agent-command"
                                        aria-label={'Copy ' + p.name + ' sign-in command'}
                                        onClick={async () => {
                                            try {
                                                await navigator.clipboard.writeText(command);
                                                setCopied(p.id);
                                                setTimeout(() => setCopied(null), 1800);
                                            } catch {
                                                setError('Select the command and copy it into your terminal.');
                                            }
                                        }}
                                    >
                                        <code>{command}</code>
                                        {copied === p.id ? <Check size={13} /> : <Copy size={13} />}
                                    </button>
                                </div>
                                <button
                                    className={linked ? '' : 'agent-connect'}
                                    aria-label={(linked ? 'Disconnect ' : 'Connect ') + p.name}
                                    disabled={locked}
                                    onClick={async () => {
                                        if (linked) {
                                            await ai.disconnect(p.id);
                                            return;
                                        }
                                        const c = await ai.connectProvider(p.id);
                                        if (c) {
                                            onConnected(c);
                                            onClose();
                                        }
                                    }}
                                >
                                    {linked ? 'Disconnect' : 'Connect'}
                                </button>
                            </section>
                        );
                    })}
                    <h3>Vulcan account</h3>
                    {status ? (
                        <>
                            <section>
                                <span>
                                    {status.paid
                                        ? 'Vulcan Plus · ' + status.recent + ' tasks in 30 days'
                                        : status.remaining + ' of 50 free robot tasks left'}
                                </span>
                                <button disabled={locked} onClick={() => void link('logout')}>
                                    Sign out
                                </button>
                            </section>
                            <label>
                                <input
                                    disabled={!ai.connection || locked}
                                    type="checkbox"
                                    checked={remote}
                                    onChange={(e) => {
                                        if (e.target.checked) localStorage.setItem('vulcan.desktop.share', status.device);
                                        else localStorage.removeItem('vulcan.desktop.share');
                                        setRemote(e.target.checked);
                                        if (!e.target.checked) void call('poll', { enabled: false }).catch(() => {});
                                    }}
                                />{' '}
                                Allow web and phone requests
                            </label>
                            <p>Review each request here before it runs. The conversation and reply pass through Vulcan.</p>
                            <button onClick={() => void openUrl(site + '/account/subscriptions')}>
                                {status.paid ? 'Manage subscription' : 'Upgrade to Plus'}
                            </button>
                        </>
                    ) : (
                        <>
                            <p>Link your account for read-only robot tools and remote chat. Your first robot and 50 tasks are free.</p>
                            {open && (
                                <DeviceSignIn
                                    site={site}
                                    visit={openUrl}
                                    begin={() => call('start')}
                                    complete={async () => (await call('complete')).linked === true}
                                    done={() => {
                                        void call('status')
                                            .then(setStatus)
                                            .catch((e) => setError(String(e)));
                                    }}
                                />
                            )}
                            <button className="agent-link" onClick={() => void openUrl(site + '/account/vulcan')}>
                                Get a one-time code <ArrowUpRight size={15} />
                            </button>
                            <form
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    void link('link', new FormData(e.currentTarget).get('code'));
                                }}
                            >
                                <input
                                    name="code"
                                    type="password"
                                    required
                                    autoComplete="off"
                                    aria-label="Connection code"
                                    placeholder="Connection code"
                                />
                                <button disabled={locked}>Link account</button>
                            </form>
                        </>
                    )}
                    {(ai.error || error) && <p role="alert">{ai.error || error}</p>}
                </div>
            </dialog>
            <dialog
                ref={review}
                className="ai-dialog"
                aria-label="Review remote request"
                onCancel={(e) => {
                    e.preventDefault();
                    void handle(false);
                }}
            >
                {job && (
                    <div className="ai-dialog-content agent-settings">
                        <h2>Remote request for {job.request.provider}</h2>
                        <p>{job.request.toolsEnabled ? 'Read-only robot tools enabled' : 'Chat only'}</p>
                        <div className="remote-history">
                            {job.request.messages.map((m, i) => (
                                <p key={i}>
                                    <strong>{m.role}</strong>
                                    <br />
                                    {m.content}
                                </p>
                            ))}
                        </div>
                        <section>
                            {busy ? (
                                <button onClick={() => void call('cancel', { requestId: job.id })}>Stop</button>
                            ) : (
                                <>
                                    <button onClick={() => void handle(false)}>Decline</button>
                                    <button disabled={locked} onClick={() => void handle(true)}>
                                        Approve once
                                    </button>
                                </>
                            )}
                        </section>
                    </div>
                )}
            </dialog>
        </>
    );
}

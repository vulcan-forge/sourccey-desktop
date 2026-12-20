'use client';
import { useState, useRef, useEffect } from 'react';
import { DeviceSignIn } from './device-sign-in';
import { ArrowUpRight, Bot } from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { aiProviders, type AIConnection, type AIProviderId } from '@/workspace/lib/ai';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { desktopInfo, workspaceFetch } from '@/workspace/lib/transport';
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
const defaultSite = process.env.NEXT_PUBLIC_VULCAN_SITE || 'https://vulcanrobotics.ai';
export function AIConnections({
    ai,
    accountOnly = false,
    onExternal,
    open,
    onClose,
    onConnected,
}: {
    ai: ReturnType<typeof useAIConnection>;
    accountOnly?: boolean;
    onExternal: () => void;
    open: boolean;
    onClose: () => void;
    onConnected: (c: AIConnection) => void;
    initialProvider?: AIProviderId;
    onModels: (id: AIProviderId) => void;
}) {
    const [site, setSite] = useState(defaultSite);
    useEffect(() => {
        if (isTauri()) void desktopInfo().then(info => {
            if (info.staging) setSite('https://staging.vulcanrobotics.ai');
        }).catch(() => {});
    }, []);
    type Phase = 'ready' | 'missing' | 'login' | 'installed' | 'cancelled' | 'failed';
    const [checks, setChecks] = useState<Partial<Record<AIProviderId, Phase>>>({});
    const [progress, setProgress] = useState<{id: AIProviderId; text: string}>();
    const attempt = useRef(0);
    function setup(provider:AIProviderId, action:string) {
        return invoke<Phase>('agent_setup',{provider,action});
    }
    useEffect(() => {
        if (!open || accountOnly) return;
        let active=true;
        for(const {id} of aiProviders){
            void setup(id,'probe').then(phase=>{
                if(active) setChecks(old=>({...old,[id]:phase}));
            }).catch(()=>{if(active) setChecks(old=>({...old,[id]:'failed'}));});
        }
        return ()=>{active=false;};
    },[open,accountOnly]);
    const [expanded, setExpanded] = useState<AIProviderId>();
    function cancelSetup() {
        attempt.current++;
        if (progress) void setup(progress.id, 'cancel').catch(() => {});
        setProgress(undefined);
        setExpanded(undefined);
        setChecks({});
        setError('');
        onClose();
    }
    async function connect(id: AIProviderId, action: 'probe' | 'install' | 'login' | 'connect') {
        const n = ++attempt.current;
        setError('');
        setExpanded(id);
        try {
            if (action === 'install') {
                setProgress({ id, text: 'Downloading and verifying…' });
                const result = await setup(id, 'install');
                if (attempt.current !== n || result === 'cancelled') return;
                // A new client can reuse an existing login. Never open a browser here.
                action = 'probe';
            }
            if (action !== 'connect') {
                setProgress({ id, text: action === 'login' ? 'Finish sign-in in your browser…' : 'Checking this computer…' });
                const phase = await setup(id, action);
                if (attempt.current !== n || phase === 'cancelled') return;
                setChecks(old => ({ ...old, [id]: phase }));
                if (phase !== 'ready' || action === 'probe') return;
            }
            setProgress({ id, text: 'Connecting…' });
            const c = await ai.connectProvider(id);
            if (attempt.current !== n) return;
            if (c) {
                setExpanded(undefined);
                setChecks({});
                onConnected(c);
                onClose();
            } else setChecks(old => ({ ...old, [id]: 'failed' }));
        } catch (e) {
            if (attempt.current === n) setError(String(e));
        } finally {
            if (attempt.current === n) setProgress(undefined);
        }
    }
    const ref = useRef<HTMLDialogElement>(null),
        review = useRef<HTMLDialogElement>(null);
    const [status, setStatus] = useState<{ paid: boolean; remaining: number; recent: number; device: string } | null>(null);
    const [remote, setRemote] = useState(false),
        [job, setJob] = useState<Job | null>(null);
    const [busy, setBusy] = useState(false),
        [error, setError] = useState('');
    const locked = ai.busy || ai.pending || busy || !!progress;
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
            <dialog ref={ref} className="ai-dialog" aria-label={accountOnly ? "Vulcan account" : "Desktop agents"} onCancel={cancelSetup}>
                <div className="ai-dialog-heading">
                    <div>
                        <BackButton label="Close AI connections" onClick={cancelSetup} />
                        <h2>{accountOnly ? "Vulcan account" : "Desktop agents"}</h2>
                    </div>
                </div>
                <div className="ai-dialog-content agent-settings">
                    {!accountOnly ? <>
                        <p>Choose an agent to use with your subscription. Your plan’s usage limits apply.</p>
                        {aiProviders.map(({ id, name }) => {
                            const linked = ai.connections.some(c => c.provider === id);
                            const phase = checks[id];
                            const show = expanded === id && !linked;
                            const label = id === 'codex' ? 'ChatGPT' : 'Claude';
                            const action = linked ? 'Disconnect' : phase === 'ready' ? 'Connect' :
                                phase === 'failed' ? 'Retry' : !phase ? 'Checking…' :
                                !show ? 'Set up' : phase === 'missing' ? 'Install' : 'Open';
                            const detail = progress?.id === id ? progress.text : linked ? 'Connected' :
                                phase === 'ready' ? 'Signed in' : phase === 'missing' ? 'Install on this computer' :
                                phase === 'login' ? 'Sign in with ' + label : phase === 'failed' ?
                                'Unable to verify sign-in' : 'Checking this computer…';
                            function choose() {
                                if (linked) return void ai.disconnect(id);
                                if (phase === 'ready') return void connect(id, 'connect');
                                if (phase === 'failed') return void connect(id, 'probe');
                                if (!show) {
                                    setError('');
                                    setExpanded(id);
                                    return;
                                }
                                void connect(id, phase === 'missing' ? 'install' : 'login');
                            }
                            return <section className="agent-option" key={id}>
                                <Bot size={20} aria-hidden="true"/>
                                <div>
                                    <strong>{name}</strong>
                                    <small role="status">{detail}</small>
                                    {show && <div className="agent-steps">
                                        <ol>
                                            <li aria-current={phase === 'missing' ? 'step' : undefined}>
                                                {phase === 'missing' ? 'Install ' + name : phase === 'failed' ? 'Check installation' : 'Installed'}
                                            </li>
                                            <li aria-current={phase === 'login' ? 'step' : undefined}>
                                                {phase === 'ready' ? 'Signed in' : 'Sign in with ' + label}
                                            </li>
                                        </ol>
                                        {phase === 'login' && !progress && <small>Open the sign-in page in your browser. Chat starts when your login is verified.</small>}
                                        {!progress && <button className="agent-link" disabled={locked} onClick={() => void connect(id, 'probe')}>Check again</button>}
                                    </div>}
                                </div>
                                <button disabled={locked || (!linked && !phase)} className={linked ? '' : 'agent-connect'}
                                    aria-label={action + ' ' + name} onClick={choose}>{action}</button>
                            </section>;
                        })}
                        {progress && <button onClick={cancelSetup}>Cancel setup</button>}
                        <button className="agent-link" disabled={locked} onClick={()=>{cancelSetup();onExternal()}}>External agents · Gemini CLI and Grok Build <ArrowUpRight size={15}/></button>
                        <p>To use your agent on the web, enable web and phone requests in your Vulcan account.</p>
                    </> : <>
                    <h3>Vulcan account{site === 'https://staging.vulcanrobotics.ai' ? ' · Staging' : ''}</h3>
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
                            <p>Connect to nearby robots without signing in. Link your account for agent tools and remote chat.</p>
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
                            <button className="agent-link" onClick={() => void openUrl(site + '/signup')}>Create an account <ArrowUpRight size={15}/></button>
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
                    </>}
                    {(error || ai.error) && <p role="alert">{error || ai.error}</p>}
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

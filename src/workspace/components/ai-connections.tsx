'use client';
import { SetupSteps, type Action, type Phase, type Update, type Progress } from "./setup-steps";
import { LocalAgent } from "./local-agent";
import { AgentLogo } from "./agent-logo";
import { useState, useRef, useEffect } from 'react';
import { DeviceSignIn } from './device-sign-in';
import { ArrowUpRight, Plug } from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { aiProviders, type AIConnection, type AIProviderId } from '@/workspace/lib/ai';
import { Channel, isTauri, invoke } from '@tauri-apps/api/core';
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
type Job = { id: string; request: { studioContext?:{image?:{camera:string}}; provider: AIProviderId | 'claude-api'; model?: string; effort?: string; fast?: boolean; toolsEnabled: boolean; messages: { role: string; content: string }[] } };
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
    const [checks, setChecks] = useState<Partial<Record<AIProviderId, Phase>>>({});
    const [progress, setProgress] = useState<Progress>();
    const attempt = useRef(0);
    function setup(provider:AIProviderId, action:string, onUpdate?: (event: Update) => void) {
        const onProgress = new Channel<Update>();
        onProgress.onmessage = event => onUpdate?.(event);
        const request = invoke<Phase>('agent_setup', {provider, action, onProgress});
        if (action !== 'probe') return request;
        return new Promise<Phase>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Agent check timed out. Try again.')), 16000);
            request.then(resolve, reject).finally(() => clearTimeout(timeout));
        });
    }
    useEffect(() => {
        if (!open || accountOnly) return;
        let active=true;
        for(const {id} of aiProviders){
            if (id === 'local') continue;
            void setup(id,'probe').then(phase=>{
                if(active) setChecks(old=>({...old,[id]:phase}));
            }).catch((err)=>{
                const phase = String(err).includes('Unsupported setup request') ? 'restart' : 'failed';
                if(active) setChecks(old=>({...old,[id]:phase}));
            });
        }
        return ()=>{active=false;};
    },[open,accountOnly]);
    const [expanded, setExpanded] = useState<AIProviderId>();
    async function stopSetup() {
        const n = ++attempt.current;
        setError('');
        ai.setError('');
        if (progress && (progress.action === 'install' || progress.action === 'login')) {
            const id = progress.id;
            setProgress({ id, action: 'cancel' });
            try {
                await setup(id, 'cancel');
            } catch {
                if (attempt.current === n) {
                    setProgress(undefined);
                    setError('Could not confirm cancellation. Check the agent before retrying.');
                }
                return;
            }
        }
        if (attempt.current !== n) return;
        setProgress(undefined);
        setExpanded(undefined);
    }
    function cancelSetup() {
        attempt.current++;
        if (progress && (progress.action === 'install' || progress.action === 'login')) void setup(progress.id, 'cancel').catch(() => {});
        setProgress(undefined);
        setExpanded(undefined);
        setChecks({});
        setError('');
        onClose();
    }
    async function connect(id: AIProviderId, action: Action) {
        const n = ++attempt.current;
        setError('');
        setExpanded(id);
        ai.setError('');
        const report = (update: Update) => {
            if (attempt.current === n) setProgress(old =>
                old?.id === id && (old.action === 'install' || old.action === 'login')
                    ? { ...old, update } : old);
        };
        try {
            if (action === 'install') {
                setProgress({ id, action });
                const result = await setup(id, 'install', report);
                if (attempt.current !== n || result === 'cancelled') return;
                // A new client can reuse an existing login. Never open a browser here.
                action = 'probe';
            }
            if (action !== 'connect') {
                setProgress({ id, action });
                const phase = await setup(id, action, report);
                if (attempt.current !== n || phase === 'cancelled') return;
                setChecks(old => ({ ...old, [id]: phase }));
                if (phase !== 'ready' || action === 'probe') return;
            }
            setProgress({ id, action: 'connect' });
            const c = await ai.connectProvider(id);
            if (attempt.current !== n) return;
            if (c) {
                setExpanded(undefined);
                setChecks({});
                onConnected(c);
                onClose();
            } else setChecks(old => ({ ...old, [id]: 'failed' }));
        } catch (e) {
            if (attempt.current === n) {
                setError(e instanceof Error ? e.message : String(e));
                if (action === 'probe') setChecks(old => ({ ...old, [id]: 'failed' }));
            }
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
        if (!remote || locked || !status || job) return;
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
        let usage:unknown;
        let summaries:string[]=[];
        let activity:{name:string;failed:boolean}[]=[];
        try {
            if (approved) {
                const result=await call('chat', { ...job.request, remote: true, requestId: job.id });
                message=result.message;
                usage=result.usage;
                if(job.request.provider==="codex") summaries=result.summaries??[];
                // Proposals already travel in the reviewed message. Do not
                // share native tool arguments, images, or raw results.
                if(job.request.toolsEnabled) activity=(result.tools??[])
                    .filter((t:{result?:{studioRequest?:unknown}})=>!t.result?.studioRequest)
                    .map((t:{name:string;result?:{error?:unknown}})=>({name:t.name,failed:!!t.result?.error}));
            }
        } catch (e) {
            setError(String(e));
        }
        try {
            await call('reply', { id: job.id, message, usage, summaries, activity });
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
            <dialog ref={ref} className={accountOnly ? "ai-dialog" : "ai-dialog agent-manager"} aria-label={accountOnly ? "Vulcan account" : "Desktop agents"} onCancel={cancelSetup}
                onClick={event => {
                  if (accountOnly || event.target !== event.currentTarget) return;
                  const {left,right,top,bottom} = event.currentTarget.getBoundingClientRect();
                  const {clientX:x,clientY:y} = event;
                  if (x < left || x >= right || y < top || y >= bottom) cancelSetup();
                }}>
                <div className="ai-dialog-heading">
                    <div>
                        <BackButton label="Close AI connections" onClick={cancelSetup} />
                        <h2>{accountOnly ? "Vulcan account" : ai.connections.length ? "Manage agents" : ai.checkingAgents ? "Agents" : "Connect an agent"}</h2>
                    </div>
                </div>
                <div className="ai-dialog-content agent-settings">
                    {!accountOnly ? <>
                        <p>{ai.connections.length ? ai.connections.length+" connected · Switch models in chat or add another agent." : "Choose a provider or connect a model on this computer."}</p>
                        {ai.connections.some(c=>c.provider==="codex") && <CodexUsage/>}
                        <h3 className="agent-group">Providers</h3>
                        {aiProviders.map(({ id, name }) => {
                            const linked = ai.connections.some(c => c.provider === id);
                            if (id === 'local') {
                                const current = ai.connections.find(c => c.provider === id);
                                const show = expanded === id && !linked;
                                return <div className="agent-local" key={id}>
                                <h3 className="agent-group">Local &amp; external</h3>
                                <section className="agent-option" data-active={linked}>
                                    <AgentLogo provider={id} size={28} />
                                    <div>
                                        <strong>{name}</strong>
                                        <small>{current?.models[0]?.name ?? 'On this computer'} · Studio tools</small>
                                    </div>
                                    <button disabled={locked} className={linked ? '' : 'agent-connect'}
                                        aria-label={linked ? 'Disconnect Local model' : show ? 'Close local setup' : 'Set up Local model'}
                                        onClick={() => linked ? void ai.disconnect(id) : setExpanded(show ? undefined : id)}>
                                        {linked ? 'Disconnect' : show ? 'Close' : 'Set up'}
                                    </button>
                                    {show && <LocalAgent disabled={locked} connect={async choice => {
                                        const n = ++attempt.current;
                                        const result = await ai.connectProvider('local', choice);
                                        if (result && n === attempt.current) {
                                            setExpanded(undefined);
                                            onConnected(result);
                                            onClose();
                                        }
                                    }} />}
                                </section></div>;
                            }
                            const phase = checks[id];
                            const show = expanded === id && !linked;
                            const label = {codex:'ChatGPT',claude:'Claude',grok:'xAI',antigravity:'Google'}[id];
                            const running = progress?.id === id ? progress : undefined;
                            const canCancel = show && running?.action !== 'connect' && running?.action !== 'cancel';
                            const action = linked ? 'Disconnect' : running?.action === 'cancel' ? 'Stopping…' :
                                running?.action === 'connect' ? 'Connecting…' : show ? 'Cancel' :
                                phase === 'ready' ? 'Connect' : phase === 'restart' ? 'Restart required' :
                                phase === 'failed' ? 'Retry' : !phase ? 'Checking…' : 'Set up';
                            const detail = linked ? 'Connected' :
                                phase === 'api' ? 'API key required' : phase === 'restart' ? 'Restart Vulcan Studio to enable this agent' : phase === 'ready' ? (id === 'claude' ? 'API key configured' : 'Signed in') : phase === 'missing' ? {codex:'ChatGPT',claude:'API billing',grok:'xAI',antigravity:'Google'}[id] :
                                phase === 'login' ? 'Sign in with ' + label : phase === 'failed' ?
                                'Unable to verify sign-in' : 'Checking this computer…';
                            function choose() {
                                if (linked) return void ai.disconnect(id);
                                if (show) return void stopSetup();
                                if (phase === 'ready') return void connect(id, 'connect');
                                if (phase === 'failed') return void connect(id, 'probe');
                                setError('');
                                ai.setError('');
                                setExpanded(id);
                            }
                            return <section className="agent-option" key={id} data-active={linked}>
                                <AgentLogo provider={id} size={28} />
                                <div>
                                    <strong>{name}</strong>
                                    <small role="status">{!phase && !linked && <span className="spinner" aria-hidden />}{detail}{(id === 'grok' || id === 'antigravity') && ' · Studio tools'}</small>
                                </div>
                                <button disabled={(!canCancel && locked) || (!linked && (!phase || phase === 'restart'))}
                                    className={linked || show ? '' : 'agent-connect'}
                                    aria-label={canCancel ? 'Cancel setup for ' + name : action + ' ' + name} onClick={choose}>{action}</button>
                                {show && phase && <SetupSteps id={id} name={name} phase={phase} label={label}
                                    progress={running} error={error || ai.error} disabled={locked}
                                    run={next => void connect(id, next)} />}
                            </section>;
                        })}
                        <section className="agent-option">
                            <Plug size={23} className="agent-logo" aria-hidden="true" />
                            <div>
                                <strong>External MCP clients</strong>
                                <small>Connect your own agent</small>
                            </div>
                            <button className="agent-connect" disabled={locked} aria-label="Set up external MCP clients" onClick={() => { cancelSetup(); onExternal(); }}>
                                Set up
                            </button>
                        </section>
                        <details className="agent-help">
                            <summary>Usage and web access</summary>
                            <p>Local robot tools don’t use your Vulcan task allowance. Provider limits and charges apply. Claude Code uses separate API billing.</p>
                            <p>To use an agent on the website, enable web requests in your Vulcan account. Web chats go through the Vulcan relay and require approval here.</p>
                        </details>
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
                                    disabled={locked}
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
                            <p>Nearby robots and their Desktop agent tools work without a Vulcan account. Link Vulcan for remote chat and external clients.</p>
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
                    {(accountOnly || !expanded || expanded === "local") && (error || ai.error) && <p role="alert">{error || ai.error}</p>}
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
                        <h2>Remote request for {job.request.provider === 'claude-api' ? 'Claude Code (billed to your API key)' : aiProviders.find(p => p.id === job.request.provider)?.name ?? job.request.provider}</h2>
                        {job.request.provider === 'codex' && <p>{[
                            job.request.model || 'Desktop default', job.request.effort,
                            job.request.fast ? 'Fast · increased usage' : 'Standard speed'
                        ].filter(Boolean).join(' · ')}</p>}
                        <p>Replies include available public summaries and tool names.</p>
                        {job.request.studioContext?.image && <p>Includes a camera snapshot · {job.request.studioContext.image.camera}</p>}
                        <p>{job.request.toolsEnabled ? 'Robot tools · Motion requires review in Studio' : 'Chat only'}</p>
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

type UsageWindow={used:number;minutes:number;reset?:number};
function CodexUsage(){
    const [windows,setWindows]=useState<UsageWindow[]>();
    const [loading,setLoading]=useState(false);
    async function refresh(){
        if(loading)return;
        setLoading(true);
        try{
            const data=await call("usage");
            setWindows(Array.isArray(data.windows)?data.windows:[]);
        }catch{setWindows([]);}
        finally{setLoading(false);}
    }
    return <details className="codex-usage" onToggle={e=>{if(e.currentTarget.open && !windows)void refresh();}}>
        <summary>Codex plan usage</summary>
        {windows?.map(({used,minutes,reset},i)=><div key={i}>
            <span>{minutes%1440===0?minutes/1440+"d":minutes%60===0?minutes/60+"h":minutes+" min"} · {used}% used</span>
            <progress max={100} value={used} aria-label={"Codex usage over "+minutes+" minutes"}/>
            {reset && <small>Resets {new Date(reset*1000).toLocaleString()}</small>}
        </div>)}
        {windows?.length===0 && <div>Plan usage unavailable from this CLI.</div>}
        <button type="button" disabled={loading} onClick={()=>void refresh()}>{loading?"Reading usage…":"Refresh usage"}</button>
    </details>;
}

'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Square } from './icons';
import { workspaceFetch } from '../lib/transport';
import type { RobotConnection } from '../lib/robot-runtime';

type Status = {
    connected: boolean;
    armed: boolean;
    running: boolean;
    recording: boolean;
    frames: number;
    action: string | null;
    saving: boolean;
    message: string | null;
};

async function request(id: string, action: string, args: Record<string, unknown> = {}): Promise<Status> {
    const response = await workspaceFetch('/api/camera/' + action, { method: 'POST', body: JSON.stringify({ robot_id: id, ...args }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Teleoperator unavailable.');
    return data;
}

function sampler() {
    const canvas = document.createElement('canvas'),
        grid = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 360;
    grid.width = 32;
    grid.height = 24;
    const ctx = canvas.getContext('2d'),
        small = grid.getContext('2d', { willReadFrequently: true });
    let time = -1;
    return (video: HTMLVideoElement) => {
        if (!ctx || !small || video.readyState < 2 || video.paused || video.currentTime <= time || !video.videoWidth)
            throw new Error('Camera paused. Check the feed and start again.');
        time = video.currentTime;
        const ratio = Math.min(480 / video.videoWidth, 360 / video.videoHeight);
        const w = video.videoWidth * ratio,
            h = video.videoHeight * ratio;
        ctx.fillRect(0, 0, 480, 360);
        ctx.drawImage(video, (480 - w) / 2, (360 - h) / 2, w, h);
        small.drawImage(canvas, 0, 0, 32, 24);
        const pixels = small.getImageData(0, 0, 32, 24).data;
        const pose = Array.from({ length: 768 }, (_, i) => Math.round((pixels[i * 4]! + pixels[i * 4 + 1]! * 2 + pixels[i * 4 + 2]!) / 4));
        return { jpeg: canvas.toDataURL('image/jpeg', 0.65).split(',')[1], pose };
    };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const defaults = 'Thumb up = forward, thumb down = back, point to turn';
export function Teleoperator({
    id,
    available,
    connection,
    installed,
    gesturesMode,
    chooseGestures,
}: {
    gesturesMode: boolean;
    chooseGestures: (enabled: boolean) => void;
    id: string;
    available: boolean;
    connection?: RobotConnection | null;
    installed: boolean;
}) {
    const [status, setStatus] = useState<Status>();
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    const [device, setDevice] = useState('');
    const [preview, setPreview] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [record, setRecord] = useState(false);
    const [gestures, setGestures] = useState(defaults);
    const [delegate, setDelegate] = useState(false);
    const feed = useRef<HTMLVideoElement>(null);
    const stream = useRef<MediaStream | null>(null);
    const nonce = useRef('');
    const generation = useRef(0);
    const canMove = available && !!connection?.commandsEnabled;
    const stop = useCallback(
        (close = false) => {
            generation.current++;
            const ticket = nonce.current;
            nonce.current = '';
            if (close) {
                stream.current?.getTracks().forEach((t) => t.stop());
                stream.current = null;
                if (feed.current) feed.current.srcObject = null;
                setPreview(false);
            }
            if (ticket)
                void request(id, 'stop', { nonce: ticket })
                    .then((s) => {
                        if (!nonce.current) setStatus(s);
                    })
                    .catch((e) => setError(message(e)));
        },
        [id]
    );

    useEffect(() => {
        let alive = true;
        const refresh = () =>
            navigator.mediaDevices
                ?.enumerateDevices()
                .then((list) => {
                    if (alive) setDevices(list.filter((d) => d.kind === 'videoinput'));
                })
                .catch(() => {});
        void refresh();
        const close = () => stop(true);
        navigator.mediaDevices?.addEventListener('devicechange', refresh);
        window.addEventListener('blur', close);
        window.addEventListener('pagehide', close);
        document.addEventListener('visibilitychange', close);
        return () => {
            alive = false;
            close();
            navigator.mediaDevices?.removeEventListener('devicechange', refresh);
            window.removeEventListener('blur', close);
            window.removeEventListener('pagehide', close);
            document.removeEventListener('visibilitychange', close);
        };
    }, [stop]);

    useEffect(() => {
        let alive = true;
        if (gesturesMode && (!status || status.saving)) {
            const poll = () =>
                request(id, 'status')
                    .then((s) => {
                        if (alive) setStatus(s);
                    })
                    .catch((e) => {
                        if (alive) setError(message(e));
                    });
            if (!status) void poll();
            const timer = setInterval(() => void poll(), 1000);
            return () => {
                alive = false;
                clearInterval(timer);
            };
        }
    }, [id, status, gesturesMode]);

    useEffect(() => {
        if (!canMove && nonce.current) stop();
    }, [canMove, stop]);

    useEffect(() => {
        if (!gesturesMode || !status?.armed || !nonce.current) return;
        const ticket = nonce.current;
        const sample = sampler();
        let sending = false;
        const tick = async () => {
            if (sending || ticket !== nonce.current) return;
            sending = true;
            try {
                const track = stream.current?.getVideoTracks()[0];
                if (!feed.current || !track || track.muted || track.readyState !== 'live' || document.hidden || !document.hasFocus())
                    throw new Error('Camera unavailable.');
                const next = await request(id, 'frame', { nonce: ticket, ...sample(feed.current) });
                if (ticket === nonce.current) {
                    if (!next.armed) nonce.current = '';
                    if (!next.connected) stop(true);
                    setStatus(next);
                }
            } catch (e) {
                if (ticket === nonce.current) {
                    setError(message(e));
                    stop();
                }
            } finally {
                sending = false;
            }
        };
        const timer = setInterval(() => void tick(), 250);
        return () => clearInterval(timer);
    }, [gesturesMode, id, status?.armed, stop]);

    async function openCamera() {
        stop(true);
        const version = generation.current;
        setError('');
        setBusy(true);
        try {
            if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access is unavailable on this device.');
            const media = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: device ? { deviceId: { exact: device } } : { facingMode: 'user' },
            });
            if (generation.current !== version || !feed.current) {
                media.getTracks().forEach((t) => t.stop());
                return;
            }
            stream.current = media;
            const track = media.getVideoTracks()[0]!;
            track.onended = track.onmute = () => {
                if (stream.current === media) {
                    stop(true);
                    setError('Camera interrupted. Reconnect to continue.');
                }
            };
            feed.current.srcObject = media;
            await feed.current.play();
            const list = await navigator.mediaDevices.enumerateDevices();
            if (stream.current !== media) return;
            setDevices(list.filter((d) => d.kind === 'videoinput'));
            setDevice(track.getSettings().deviceId || '');
            setPreview(true);
        } catch {
            if (version === generation.current) {
                stop(true);
                setError('Can’t open camera. Check system permissions or choose another device.');
            }
        } finally {
            setBusy(false);
        }
    }

    async function start() {
        const ticket = crypto.randomUUID();
        nonce.current = ticket;
        setBusy(true);
        setError('');
        try {
            const next = await request(id, 'arm', {
                nonce: ticket,
                gestures: gestures.trim().replace(/\s+/g, ' '),
                record: installed && record,
                delegate,
            });
            if (ticket !== nonce.current) {
                await request(id, 'stop', { nonce: ticket });
                return;
            }
            setStatus(next);
        } catch (e) {
            if (ticket === nonce.current) {
                stop();
                setError(message(e));
            }
        } finally {
            setBusy(false);
        }
    }

    async function connect(key?: string) {
        setBusy(true);
        setError('');
        try {
            setStatus(await request(id, key === undefined ? 'disconnect' : 'connect', { key }));
        } catch (e) {
            setError(message(e));
        } finally {
            setBusy(false);
        }
    }

    const armed = !!status?.armed;
    return (
        <section id="robot-teleoperator-panel" aria-label="Camera teleoperator" className="camera-operator">
            <div className="operator-modes" role="group" aria-label="Teleoperator mode">
                <button type="button" aria-pressed={!gesturesMode} disabled={armed || busy} onClick={()=>chooseGestures(false)}>Manual</button>
                <button type="button" aria-pressed={gesturesMode} disabled={armed || busy} onClick={()=>chooseGestures(true)}>AI gestures</button>
            </div>
            <div className={gesturesMode ? "operator-layout" : "operator-local"}>
                        <div className="operator-preview">
                            <div className="operator-row">
                                <select
                                    aria-label="Operator camera"
                                    value={device}
                                    disabled={busy || armed}
                                    onChange={(e) => {
                                        stop(true);
                                        setDevice(e.target.value);
                                    }}
                                >
                                    <option value="">Front camera · recommended</option>
                                    {devices
                                        .filter((d) => d.deviceId)
                                        .map((d, i) => (
                                            <option key={d.deviceId} value={d.deviceId}>
                                                {d.label || 'Camera ' + (i + 1)}
                                            </option>
                                        ))}
                                </select>
                                <button
                                    className="robot-subtle"
                                    disabled={busy || armed}
                                    onClick={() => (preview ? stop(true) : void openCamera())}
                                >
                                    {preview ? 'Camera off' : 'Preview'}
                                </button>
                            </div>
                            <div className="operator-video">
                                <video ref={feed} autoPlay muted playsInline aria-label="Operator preview" hidden={!preview} />
                                {!preview && (
                                    <>
                                        <Camera size={30} />
                                        <strong>Local camera</strong>
                                        <p>Preview stays on this computer until you start AI gestures.</p>
                                    </>
                                )}
                                {preview && (
                                    <span>
                                        {status?.running
                                            ? status.recording
                                                ? 'Recording · ' + status.frames + ' frames'
                                                : 'Live'
                                            : armed
                                              ? 'Waiting for agent'
                                              : 'Local preview'}
                                    </span>
                                )}
                            </div>
                        </div>
                {gesturesMode && (!status?.connected ? (
                <form
                    className="operator-connect"
                    onSubmit={(e) => {
                        e.preventDefault();
                        const input = e.currentTarget.elements.namedItem('credential') as HTMLInputElement;
                        const key = input.value;
                        input.value = '';
                        void connect(key);
                    }}
                >
                    <Camera size={24} />
                    <h3>Optional AI gestures</h3>
                    <p>Astra gestures use an OpenAI API key. Manual controls and USB leaders work without one.</p>
                    <div className="operator-row">
                        <input
                            type="password"
                            name="credential"
                            autoComplete="off"
                            aria-label="OpenAI API key"
                            placeholder="OpenAI API key"
                            required
                        />
                        <button className="operator-start" disabled={busy || !status}>
                            {busy ? 'Checking…' : 'Connect'}
                        </button>
                    </div>
                </form>
            ) : (
                        <div className="operator-options">
                            <div className="operator-row">
                                <strong>GPT-6.3 Astra</strong>
                                <button
                                    className="operator-link"
                                    disabled={armed || busy}
                                    onClick={() => {
                                        stop(true);
                                        void connect();
                                    }}
                                >
                                    Disconnect AI
                                </button>
                            </div>
                            <p>
                                Hold one pose at a time. Raise or lower an arm, bend or extend an elbow, or open or close a hand at chest level.
                                Each prediction moves one small step.
                            </p>
                            <label>
                                Wheel gestures
                                <textarea
                                    rows={2}
                                    disabled={armed || busy}
                                    value={gestures}
                                    maxLength={160}
                                    onChange={(e) => setGestures(e.target.value)}
                                    placeholder="Leave blank for arms only"
                                />
                            </label>
                            <p>Try “Two fingers up = forward”. Clear for arms only. Cross arms to hold.</p>
                            <label>
                                <input
                                    type="checkbox"
                                    disabled={armed || busy || !installed}
                                    checked={record && installed}
                                    onChange={(e) => setRecord(e.target.checked)}
                                />{' '}
                                Record locally · LeRobot v3
                            </label>
                            {!installed && <p>Install LeRobot in Packages to record.</p>}
                            <label>
                                <input
                                    type="checkbox"
                                    disabled={armed || busy}
                                    checked={delegate}
                                    onChange={(e) => setDelegate(e.target.checked)}
                                />{' '}
                                Allow agent start via MCP
                            </label>
                            <p>Starting sends camera snapshots and gestures to OpenAI. API charges apply. Sessions last up to 5 minutes.</p>
                            {armed ? (
                                <button className="robot-stop" onClick={() => stop()}>
                                    <Square size={12} fill="currentColor" /> Stop teleoperator
                                </button>
                            ) : (
                                <button
                                    className="operator-start"
                                    disabled={!preview || !canMove || busy || status.saving}
                                    onClick={() => void start()}
                                >
                                    {delegate ? 'Allow agent start' : 'Start teleoperator'}
                                </button>
                            )}
                            {!canMove && <p>Check live observations, enable robot actions and stop other controllers.</p>}
                        </div>
                ))}
            </div>
            <p role="status">
                {status?.saving
                    ? 'Saving LeRobot episode…'
                    : status?.running
                      ? 'Last action · ' + status.action?.replaceAll('_', ' ')
                      : gesturesMode ? status?.message : null}
            </p>
            {error && (
                <p role="alert" className="robot-error">
                    {error}
                </p>
            )}
        </section>
    );
}

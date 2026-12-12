import { useState, useEffect, useRef } from 'react';

// Native apps keep the polling secret in Rust. The URL contains only its digest.
type Challenge = { challenge: string; platform: string; secret?: string };
type Props = {
    site: string;
    begin: () => Promise<Challenge>;
    complete: (secret?: string) => Promise<boolean>;
    visit?: (url: string) => Promise<unknown>;
    done: () => void;
};
export function DeviceSignIn(props: Props) {
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const generation = useRef(0);
    useEffect(
        () => () => {
            generation.current++;
        },
        []
    );
    async function start() {
        const version = ++generation.current;
        const tab = props.visit ? null : window.open('about:blank', '_blank');
        if (tab) tab.opener = null;
        setBusy(true);
        setError('');
        try {
            const { challenge, platform, secret } = await props.begin();
            if (version !== generation.current) {
                tab?.close();
                return;
            }
            if (!/^[0-9a-f]{64}$/.test(challenge)) throw Error('Unable to start sign-in.');
            const url = props.site + '/account/vulcan?' + new URLSearchParams({ challenge, platform });
            setCode(challenge.slice(0, 6).toUpperCase());
            if (props.visit) await props.visit(url);
            else if (tab) tab.location.replace(url);
            else throw Error('Allow this sign-in window or use a one-time code.');
            const end = Date.now() + 300000;
            while (Date.now() < end) {
                await new Promise((resolve) => setTimeout(resolve, 2000));
                if (version !== generation.current) return;
                if (await props.complete(secret)) {
                    if (version === generation.current) props.done();
                    return;
                }
            }
            throw Error('Sign-in expired. Start again.');
        } catch (e) {
            if (tab && !code) {
                try {
                    if (tab.location.href === 'about:blank') tab.close();
                } catch {
                    /* cross-origin sign-in window */
                }
            }
            if (version === generation.current) setError(String(e));
        } finally {
            if (version === generation.current) {
                setBusy(false);
                setCode('');
            }
        }
    }
    return (
        <div>
            {busy ? (
                <>
                    <p role="status">{code ? 'Approve ' + code + ' on the Vulcan website, then return here.' : 'Opening Vulcan…'}</p>
                    <button
                        type="button"
                        onClick={() => {
                            generation.current++;
                            setBusy(false);
                            setCode('');
                        }}
                    >
                        Cancel sign-in
                    </button>
                </>
            ) : (
                <button className="connect-button" type="button" onClick={() => void start()}>
                    Sign in with Vulcan
                </button>
            )}
            {error && <p role="alert">{error}</p>}
        </div>
    );
}

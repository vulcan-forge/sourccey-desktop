import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../../public/dev-browser-compat.js', import.meta.url), 'utf8');
const message = "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')";

function check(overrides = {}) {
    let handler: (event: any) => void = () => { throw new Error('Handler not installed'); };
    let prevented = false;
    let stopped = false;
    const window = {
        location: new URL('https://preview.example/'),
        addEventListener: (_name: string, callback: typeof handler) => { handler = callback; },
    };
    runInNewContext(script, { window, URL, console: { debug() {} } });
    handler({
        message, filename: 'https://preview.example/', lineno: 1,
        error: { stack: 'TypeError at global code (https://preview.example/:1:16)' },
        preventDefault() { prevented = true; },
        stopImmediatePropagation() { stopped = true; },
        ...overrides,
    });
    expect('ethereum' in window).toBe(false);
    expect(stopped).toBe(prevented);
    return prevented;
}

describe('development wallet compatibility', () => {
    it('isolates the reported inline assignment and the same extension failure', () => {
        expect(check()).toBe(true);
        expect(check({ filename: 'chrome-extension://wallet/inpage.js', lineno: 42 })).toBe(true);
    });

    it('preserves app errors, including Ethereum errors with application frames', () => {
        expect(check({ message: 'Robot connection failed' })).toBe(false);
        expect(check({ filename: 'https://preview.example/_next/app.js' })).toBe(false);
        expect(check({ error: { stack: 'at https://preview.example/_next/static/chunks/app.js:1:16' } })).toBe(false);
        expect(check({ lineno: 27 })).toBe(false);
        expect(check({ filename: '' })).toBe(false);
        expect(check({ filename: 'https://other.example/' })).toBe(false);
    });
});

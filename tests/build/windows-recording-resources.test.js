const { describe, expect, test } = require('bun:test');
const { existsSync, readFileSync } = require('fs');
const { resolve } = require('path');

const tauriDir = resolve(__dirname, '../../src-tauri');
const base = JSON.parse(readFileSync(resolve(tauriDir, 'tauri.conf.json'), 'utf8'));


for (const platform of ['windows','macos','linux']) describe(`${platform} recording resources`, () => {
    test('packages the recording adapters and their local imports at the runtime paths', () => {
        const config=JSON.parse(readFileSync(resolve(tauriDir, `tauri.${platform}.conf.json`),'utf8'));
        // Keep complete maps so every packaging tool sees the required runtime paths.
        const resources = config.bundle.resources ?? base.bundle.resources;
        for (const filename of [
            '__init__.py',
            'runner.py',
            'standard_runner.py',
            'naming.py',
            'teleoperator.py',
            'vulcan_vr.proto',
            'vulcan_vr_pb2.py',
        ]) {
            const source = `../scripts/vr_recording/${filename}`;
            expect(resources[source]).toBe(`scripts/vr_recording/${filename}`);
            expect(existsSync(resolve(tauriDir, source))).toBe(true);
        }
        const uv=platform==='windows'?'uv.exe':'uv';
        expect(resources[`resources/uv/${uv}`]).toBe(`resources/uv/${uv}`);
    });
});

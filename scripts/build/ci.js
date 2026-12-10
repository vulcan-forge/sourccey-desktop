// Compile the actual desktop executable without release credentials or publication.
const { copyFileSync, existsSync, rmSync, chmodSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const { nativeEnvironment } = require('./native-env');
const { toolPath } = require('./tool-path');
const { prepare } = require('./prepare-frontend');

const executable = process.platform === 'win32' ? 'uv.exe' : 'uv';
const destination = join(process.cwd(), 'src-tauri/resources/uv', executable);
let staged = false;
try {
    prepare(process.cwd(), false, true);
    if (!existsSync(destination)) {
        const locator = process.platform === 'win32' ? 'where.exe' : 'which';
        const found = spawnSync(locator, [executable], { encoding: 'utf8' });
        const source = found.status === 0 ? found.stdout.trim().split(/\r?\n/)[0] : '';
        if (!source || !existsSync(source)) throw new Error('Install uv before compiling the desktop app.');
        copyFileSync(source, destination);
        if (process.platform !== 'win32') chmodSync(destination, 0o755);
        staged = true;
    }
    const config = { build: { beforeBuildCommand: '' }, bundle: { active: false, createUpdaterArtifacts: false } };
    const environment = { ...nativeEnvironment(), PATH: toolPath() };
    for (const name of Object.keys(environment)) {
        if (name.startsWith('APPLE_') || name.startsWith('TAURI_SIGNING_')) delete environment[name];
    }
    const result = spawnSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'),
        'build', '--debug', '--no-bundle', '--ci', '--config', JSON.stringify(config), '--', '--locked'], {
        env: environment, stdio: 'inherit', windowsHide: true,
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
} catch (error) {
    console.error(`[build:ci] ${error.message}`);
    process.exitCode = 1;
} finally {
    if (staged) rmSync(destination);
}

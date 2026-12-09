// Native tests must run before any optional package or bundled uv binary is installed.
const { spawnSync } = require('child_process');
const { existsSync } = require('fs');
const { homedir } = require('os');
const { join } = require('path');
const { nativeEnvironment } = require('../build/native-env');
const config = JSON.parse(process.env.TAURI_CONFIG || '{}');
config.bundle = { ...config.bundle, resources: ['resources/uv/README.txt'] };
const userCargo = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
const cargo = process.env.CARGO || (existsSync(userCargo) ? userCargo : 'cargo');
const result = spawnSync(cargo, ['test', '-q', '--manifest-path', 'src-tauri/Cargo.toml', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...nativeEnvironment(), TAURI_CONFIG: JSON.stringify(config) },
    windowsHide: true,
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

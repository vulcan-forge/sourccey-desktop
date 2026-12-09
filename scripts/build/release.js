process.env.PATH = require('./tool-path').toolPath();
const { spawnSync } = require('child_process');
const { join } = require('path');
const { loadReleaseEnvironment } = require('./release-env');

/** @type {Partial<Record<NodeJS.Platform, 'windows' | 'macos' | 'linux'>>} */
const platformNames = { win32: 'windows', darwin: 'macos', linux: 'linux' };

/** @param {string} message */
function fail(message) {
    console.error(`[release] ${message}`);
    process.exit(1);
}

const flags = process.argv.slice(2);
if (flags.some(flag => flag === '--debug' || flag === '--no-bundle' || flag.startsWith('--target') || flag.startsWith('--bundles') || flag.startsWith('--config'))) {
    fail('Official builds use the native host and configured release bundles. Use bun tauri dev for development.');
}
loadReleaseEnvironment();


const requestedArgument = process.argv.find((argument) => argument.startsWith('--platform='));
const requestedPlatform = requestedArgument?.split('=', 2)[1];
const hostPlatform = platformNames[process.platform];
if (!hostPlatform) fail(`Unsupported release host: ${process.platform}`);
if (requestedPlatform && !['windows', 'macos', 'linux'].includes(requestedPlatform)) {
    fail(`Unknown release platform: ${requestedPlatform}`);
}
if (requestedPlatform && requestedPlatform !== hostPlatform) {
    fail(`${requestedPlatform} releases must run natively on ${requestedPlatform}; this host is ${hostPlatform}.`);
}

for (const name of ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD']) {
    if (process.env[name] === undefined || (name === 'TAURI_SIGNING_PRIVATE_KEY' && !process.env[name])) fail(`${name} is required for official updater artifacts.`);
}

const doctor = spawnSync('bun', ['scripts/build/doctor.js', '--release'], { stdio: 'inherit', env: process.env, shell: process.platform === 'win32' });
if (doctor.error || doctor.status !== 0) fail('Fix build prerequisites before starting a signed release.');

const script = join(process.cwd(), 'scripts', 'build', `release-${hostPlatform}.js`);
const forwardedArguments = process.argv.slice(2).filter((argument) => !argument.startsWith('--platform='));
console.log(`[release] Selected ${hostPlatform} release flow.`);
const result = spawnSync('bun', [script, ...forwardedArguments], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
});
if (result.error instanceof Error && result.error.message) {
    fail(`Failed to start ${hostPlatform} release flow: ${result.error.message}`);
}
process.exit(result.status ?? 1);

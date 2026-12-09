// Reuse only a verified export of the same inputs. Paths and mtimes are excluded
// so the validated export can be transferred between native CI runners.
const { createHash } = require('node:crypto');
const { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { join, dirname } = require('node:path');
const { spawnSync } = require('node:child_process');
const INPUTS = ['src', 'public', 'package.json', 'bun.lock', 'next.config.ts', 'next.config.js', 'next.config.mjs', 'tsconfig.json', 'postcss.config.mjs', 'postcss.config.js', '.env', '.env.local', '.env.production', '.env.production.local'];
function digest(root, paths) {
    const hash = createHash('sha256');
    function visit(relative) {
        const path = join(root, relative);
        if (!existsSync(path)) { hash.update(relative + '\0missing\0'); return; }
        const stat = lstatSync(path);
        if (stat.isSymbolicLink()) throw new Error(`Build inputs must not contain symlinks: ${relative}`);
        if (stat.isDirectory()) for (const name of readdirSync(path).sort()) visit(relative + '/' + name);
        else if (stat.isFile()) { const bytes = readFileSync(path); hash.update(relative + '\0' + bytes.length + '\0'); hash.update(bytes); }
    }
    for (const path of paths) visit(path);
    return hash.digest('hex');
}
function fingerprint(root, environment = process.env) {
    const publicEnv = Object.fromEntries(Object.entries(environment).filter(([key]) => key.startsWith('NEXT_PUBLIC_')).sort(([a], [b]) => a.localeCompare(b)));
    return createHash('sha256').update('sourccey-export-v1\0').update(digest(root, INPUTS)).update(JSON.stringify(publicEnv)).digest('hex');
}
function matches(root, input = fingerprint(root)) {
    try {
        const stamp = JSON.parse(readFileSync(join(root, '.local/build/frontend.json'), 'utf8'));
        return stamp.input === input && existsSync(join(root, 'out/index.html')) && stamp.output === digest(root, ['out']);
    } catch { return false; }
}
function prepare(root = process.cwd(), force = false, check = false) {
    const input = fingerprint(root);
    if (!force && matches(root, input)) { console.log('[build] Reusing verified frontend export.'); return; }
    if (check) throw new Error('Frontend export is missing or differs from current source. Run bun run build:frontend.');
    // Invalidate before building: an interrupted build must never leave a valid stamp.
    const stamp = join(root, '.local/build/frontend.json');
    rmSync(stamp, { force: true });
    const result = spawnSync('bun', ['run', 'build'], { cwd: root, env: process.env, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error('Frontend build failed.');
    if (!existsSync(join(root, 'out/index.html'))) throw new Error('Expected a Next.js static export at out/index.html.');
    if (input !== fingerprint(root)) throw new Error('Source changed while building. Run the build again.');
    mkdirSync(dirname(stamp), { recursive: true });
    writeFileSync(stamp + '.tmp', JSON.stringify({ input, output: digest(root, ['out']) }) + '\n');
    renameSync(stamp + '.tmp', stamp);
}
if (require.main === module) {
    try { prepare(process.cwd(), process.argv.includes('--force'), process.argv.includes('--check')); }
    catch (error) { console.error(`[build] ${error.message}`); process.exitCode = 1; }
}
module.exports = { fingerprint, digest, matches, prepare };

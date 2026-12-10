const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
function files(root) {
    return fs.readdirSync(root, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(root, e.name)) : e.isFile() ? [path.join(root, e.name)] : []);
}
function collect(root = process.cwd(), platform = process.platform, arch = process.arch) {
    if (!['x64', 'arm64'].includes(arch)) throw new Error(`Unsupported architecture: ${arch}`);
    const version = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'))).version;
    const bundle = path.join(root, 'src-tauri/target/release/bundle');
    const suffix = { win32: '-setup.exe', darwin: '.app.tar.gz', linux: '.AppImage' }[platform];
    if (!suffix) throw new Error('Unsupported release platform');
    let artifacts = files(bundle).filter(p => /(?:\.exe|\.dmg|\.deb|\.rpm|\.AppImage|\.app\.tar\.gz)(?:\.sig)?$/.test(p));
    const updater = artifacts.filter(p => p.endsWith(suffix));
    if (updater.length !== 1) throw new Error(`Expected exactly one ${suffix} updater; clean stale bundle artifacts first.`);
    const updaterPath = updater[0];
    if (!path.basename(updaterPath).includes(`_${version}_`)) throw new Error('Updater filename does not match this release version.');
    const signature = fs.readFileSync(updaterPath + '.sig', 'utf8').trim();
    if (!signature) throw new Error('Updater signature is missing.');
    let linuxDeb;
    if (platform === 'linux') {
        const debs = artifacts.filter(file => file.endsWith('.deb'));
        if (debs.length !== 1 || !path.basename(debs[0]).includes(`_${version}_`)) throw new Error('Expected one Debian installer for this version.');
        const deb = debs[0];
        if (!fs.existsSync(deb + '.sig')) {
            // File signing has a separate key-path option; keep key material out of arguments.
            const signerEnv = {...process.env};
            const key = process.env.TAURI_SIGNING_PRIVATE_KEY;
            if (!key) throw new Error('An updater signing key is required for the Debian installer.');
            if (fs.existsSync(key)) {
                delete signerEnv.TAURI_SIGNING_PRIVATE_KEY;
                signerEnv.TAURI_SIGNING_PRIVATE_KEY_PATH=key;
            } else {
                delete signerEnv.TAURI_SIGNING_PRIVATE_KEY_PATH;
            }
            const result = spawnSync('bun', ['scripts/build/tauri-env.js', 'signer', 'sign', deb], { cwd:root, stdio:'inherit', env:signerEnv });
            if (result.error || result.status !== 0) throw new Error('Could not sign the Debian updater artifact.');
            artifacts = files(bundle).filter(p => /(?:\.exe|\.dmg|\.deb|\.rpm|\.AppImage|\.app\.tar\.gz)(?:\.sig)?$/.test(p));
        }
        linuxDeb = {updater:path.basename(deb), signature:fs.readFileSync(deb + '.sig','utf8').trim()};
        if (!linuxDeb.signature) throw new Error('Debian updater signature is missing.');
    }
    const key = `${{win32:'windows',darwin:'darwin',linux:'linux'}[platform]}-${arch === 'arm64' ? 'aarch64' : 'x86_64'}`;
    const destination = path.join(root, '.local/release', key);
    fs.rmSync(destination, { recursive: true, force: true });
    fs.mkdirSync(destination, { recursive: true });
    const hashes = {};
    for (const artifact of artifacts) {
        const name = path.basename(artifact);
        if (hashes[name]) throw new Error(`Duplicate artifact name: ${name}`);
        fs.copyFileSync(artifact, path.join(destination, name));
        hashes[name] = createHash('sha256').update(fs.readFileSync(artifact)).digest('hex');
    }
    fs.writeFileSync(path.join(destination, 'release.json'), JSON.stringify({ version, platform:key, updater:path.basename(updaterPath), signature, linuxDeb, hashes }, null, 2) + '\n');
    console.log(`[release] Collected ${key} artifacts at ${destination}`);
    return destination;
}
function assemble(input, output, version, repository, verify = verifySignature, baseUrl) {
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) || !/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid release version or repository');
    if (baseUrl && baseUrl !== require('./storage.json').base_url) throw new Error('Unexpected desktop storage URL');
    const reports = files(input).filter(p => path.basename(p) === 'release.json');
    const expected = new Set(['windows-x86_64', 'darwin-aarch64', 'darwin-x86_64', 'linux-x86_64']);
    const platforms = {}, hashes = {}, downloads = {};
    fs.mkdirSync(output, { recursive: true });
    for (const file of reports) {
        const report = JSON.parse(fs.readFileSync(file));
        if (report.version !== version || !expected.delete(report.platform)) throw new Error('Unexpected, duplicate or mismatched platform report');
        for (const [name, hash] of Object.entries(report.hashes)) {
            if (name !== path.basename(name) || hashes[name]) throw new Error('Unsafe or duplicate artifact filename');
            const source = path.join(path.dirname(file), name);
            if (createHash('sha256').update(fs.readFileSync(source)).digest('hex') !== hash) throw new Error(`Checksum mismatch: ${name}`);
            hashes[name] = hash;
            fs.copyFileSync(source, path.join(output, name));
        }
        const updates = [[report.platform,report]];
        if (report.platform.startsWith('linux-')) {
            if (!report.linuxDeb?.updater?.endsWith('.deb')) throw new Error('Linux report must include the Debian updater.');
            updates.push([report.platform+'-deb',report.linuxDeb]);
        }
        for (const [platform,update] of updates) {
            if (!report.hashes[update.updater] || !report.hashes[update.updater + '.sig']) throw new Error('Updater and signature must both be included');
            const signature = fs.readFileSync(path.join(output, update.updater + '.sig'), 'utf8').trim();
            if (signature !== update.signature) throw new Error('Signature report mismatch');
            verify(path.join(output, update.updater), signature);
            platforms[platform] = { signature, url: baseUrl ? `${baseUrl}v${version}/${encodeURIComponent(update.updater)}` : `https://github.com/${repository}/releases/download/v${version}/${encodeURIComponent(update.updater)}` };
        }
        if (report.platform.startsWith('linux-')) platforms[report.platform+'-appimage'] = platforms[report.platform];
        for (const [platform, target] of Object.entries(require('./download-targets.json'))) {
            if (platform !== report.platform && !(report.platform === 'linux-x86_64' && platform === 'linux-x86_64-deb')) continue;
            const installers = Object.keys(report.hashes).filter(name => name.endsWith(target.suffix));
            if (installers.length !== 1) throw new Error(`Expected one website installer for ${platform}`);
            const name = installers[0];
            const origin = baseUrl || require('./storage.json').base_url;
            downloads[platform] = { url: `${origin}v${version}/${encodeURIComponent(name)}`, latestUrl: `${origin}latest/${target.alias}`, sha256: hashes[name] };
        }
    }
    if (expected.size) throw new Error(`Missing platforms: ${[...expected].join(', ')}`);
    fs.writeFileSync(path.join(output, 'latest.json'), JSON.stringify({ version, notes:`Sourccey desktop ${version}`, pub_date:new Date(process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : Date.now()).toISOString(), platforms }, null, 2) + '\n');
    fs.writeFileSync(path.join(output, 'downloads.json'), JSON.stringify({version, downloads}, null, 2) + '\n');
    fs.writeFileSync(path.join(output, 'SHA256SUMS'), Object.entries(hashes).sort().map(([name, hash]) => `${hash}  ${name}`).join('\n') + '\n');
}
function verifySignature(artifact, signature) {
    const config = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json'));
    const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sourccey-verify-'));
    try {
        fs.writeFileSync(path.join(directory, 'key.pub'), Buffer.from(config.plugins.updater.pubkey, 'base64'));
        fs.writeFileSync(path.join(directory, 'signature'), Buffer.from(signature, 'base64'));
        const result = spawnSync('minisign', ['-Vm', artifact, '-p', path.join(directory, 'key.pub'), '-x', path.join(directory, 'signature')], { stdio:'inherit' });
        if (result.error || result.status !== 0) throw new Error('Updater signature does not match the desktop trust key');
    } finally { fs.rmSync(directory, { recursive:true, force:true }); }
}
if (require.main === module) {
    try {
        if (process.argv[2] === 'assemble') assemble(process.argv[3], process.argv[4], process.argv[5], process.env.GITHUB_REPOSITORY || 'vulcan-forge/sourccey-desktop', verifySignature, require('./storage.json').base_url);
        else collect();
    } catch (error) { console.error(`[release] ${error.message}`); process.exitCode = 1; }
}
module.exports = { collect, assemble, verifySignature };

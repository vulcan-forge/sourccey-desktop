const { execFileSync } = require('node:child_process');
const { readFileSync, appendFileSync } = require('node:fs');
const { stamp } = require('./version');

function nextTag(tags, packageVersion) {
    const parse = value => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) ? value.split('.').map(Number) : null;
    const versions = [packageVersion, ...tags.filter(tag => tag.startsWith('v')).map(tag => tag.slice(1))].map(parse).filter(Boolean);
    if (!versions.length) throw new Error('No stable version is available to increment.');
    versions.sort((a, b) => b[0]-a[0] || b[1]-a[1] || b[2]-a[2]);
    const [major, minor, patch] = versions[0];
    return `v${major}.${minor}.${patch + 1}`;
}

function plan(environment, tags, packageVersion) {
    const publish = environment.EVENT === 'push' || environment.MODE === 'publish';
    if (environment.EVENT !== 'push' && publish && (environment.REF !== 'refs/heads/main' || environment.PLATFORM !== 'all')) {
        throw new Error('Publishing requires main and all platforms. Use Validate for a partial build.');
    }
    const tag = environment.EVENT === 'push' ? environment.REF_NAME : publish ? (environment.RELEASE_TAG || nextTag(tags, packageVersion)) : '';
    if (environment.EVENT !== 'push' && tag && tags.includes(tag)) throw new Error('That tag already exists. Retry its failed publish job or choose a new version.');
    return { publish, tag, version: tag ? tag.slice(1) : packageVersion };
}

if (require.main === module) {
    try {
        const tags = execFileSync('git', ['tag', '--list'], { encoding: 'utf8' }).trim().split(/\r?\n/);
        const release = plan(process.env, tags, JSON.parse(readFileSync('package.json')).version);
        if (release.publish) {
            execFileSync('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main']);
            stamp(release.tag);
        }
        for (const [name, value] of Object.entries(release)) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
        console.log(release.publish ? `Preparing ${release.tag} for all platforms.` : 'Validating without publication.');
    } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { plan, nextTag };

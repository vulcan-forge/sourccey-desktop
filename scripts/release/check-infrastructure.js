// Metadata only: never fetch or print signing secret values.
const { spawnSync } = require('node:child_process');
const repository = 'vulcan-forge/sourccey-desktop';
function gh(args) {
    const result = spawnSync('gh', args, { encoding:'utf8' });
    if (result.error || result.status !== 0) throw new Error('GitHub metadata is unavailable. Sign in to gh with repository administration access.');
    return JSON.parse(result.stdout);
}
try {
    const names = new Set(gh(['secret','list','--repo',repository,'--json','name']).map(secret=>secret.name));
    const required = ['TAURI_SIGNING_PRIVATE_KEY','TAURI_SIGNING_PRIVATE_KEY_PASSWORD','APPLE_CERTIFICATE','APPLE_CERTIFICATE_PASSWORD','APPLE_SIGNING_IDENTITY','APPLE_ID','APPLE_PASSWORD','APPLE_TEAM_ID','SPACES_ACCESS_KEY_ID','SPACES_SECRET_ACCESS_KEY'];
    // An unencrypted updater key needs no password secret; Actions supplies an empty string.
    const missing = required.filter(name=>name!=='TAURI_SIGNING_PRIVATE_KEY_PASSWORD' && !names.has(name));
    if(missing.length) { console.error('Missing repository secrets: '+missing.join(', ')); process.exitCode=1; }
    else console.log('Release secrets are configured. Windows uses a hosted runner without Authenticode; updater signing is required on every platform. Run native --check commands to validate credentials.');
} catch(error) { console.error(error.message); process.exitCode=1; }

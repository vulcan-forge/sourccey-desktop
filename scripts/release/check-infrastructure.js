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
    const required = ['TAURI_SIGNING_PRIVATE_KEY','TAURI_SIGNING_PRIVATE_KEY_PASSWORD','APPLE_CERTIFICATE','APPLE_CERTIFICATE_PASSWORD','APPLE_SIGNING_IDENTITY','APPLE_ID','APPLE_PASSWORD','APPLE_TEAM_ID'];
    // An unencrypted updater key needs no password secret; Actions supplies an empty string.
    const missing = required.filter(name=>name!=='TAURI_SIGNING_PRIVATE_KEY_PASSWORD' && !names.has(name));
    const runners=gh(['api',`repos/${repository}/actions/runners`]).runners;
    const windows=runners.find(runner=>['self-hosted','Windows','X64','sourccey-signing'].every(label=>runner.labels.some(entry=>entry.name===label)));
    if(missing.length) console.error('Missing repository secrets: '+missing.join(', '));
    if(!windows) console.error('Register a Windows x64 runner labeled sourccey-signing with access to the SafeNet token.');
    else console.log(`Windows signing runner: ${windows.name} (${windows.status})`);
    if(missing.length || !windows || windows.status!=='online') process.exitCode=1;
    else console.log('Release infrastructure metadata passed. Run the native --check commands to verify actual signing credentials.');
} catch(error) { console.error(error.message); process.exitCode=1; }

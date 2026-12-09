// Linux native smoke test. Compile with `bun tauri dev` first and start
// TAURI_WEBVIEW_AUTOMATION=true WebKitWebDriver --host=127.0.0.1 --port=4447.
// Uses real Tauri IPC. Never installs a package or sends movement commands.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';

const driver = process.env.WEBDRIVER_URL || 'http://127.0.0.1:4447';
const application = resolve(process.env.TAURI_APP_PATH || 'src-tauri/target/debug/VulcanStudio');
let session;
async function request(path, body, method = 'POST') {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60000),
  });
  const { value } = await response.json();
  if (!response.ok || value?.error) throw new Error(value?.message || `WebDriver HTTP ${response.status}`);
  return value;
}
const execute = (script, args = [], async = false) => request(`/session/${session}/execute/${async ? 'async' : 'sync'}`, { script, args });
async function waitFor(script) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (await execute(script)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Native UI timed out: ${script}`);
}
async function click(name) {
  const element = await execute(`return [...document.querySelectorAll('button, summary')].find(button =>
    (button.getAttribute('aria-label') === arguments[0] || button.innerText.replace(/\\s+/g,' ').trim() === arguments[0]) && button.getClientRects().length);`, [name]);
  if (!element) {
    console.error(await execute(`return [...document.querySelectorAll('dialog[open] button')].map(b=>({text:b.innerText,rects:b.getClientRects().length}));`));
    await writeFile(join(tmpdir(),'sourccey-native-package-failure.png'),Buffer.from(await request(`/session/${session}/screenshot`,undefined,'GET'),'base64'));
  }
  assert(element, `Visible button: ${name}`);
  const id = element['element-6066-11e4-a52e-4f735466cecf'];
  await request(`/session/${session}/element/${id}/click`, {});
}
const screenshot = process.env.SOURCCEY_NATIVE_SCREENSHOT || join(tmpdir(), 'sourccey-native-desktop.png');
try {
  const created = await request('/session', { capabilities: { alwaysMatch: {
    'webkitgtk:browserOptions': { binary: application },
  } } });
  session = created.sessionId;
  await waitFor(`return !!document.querySelector('[aria-label="Open navigation"]');`);
  assert.equal(await execute('return window.isTauri;'), true);
  assert.equal(await execute(`return !!document.querySelector('#workspace-navigation')?.getClientRects().length;`), false);
  assert.equal(await execute(`return !!document.querySelector('#robot-panel');`), false);
  assert.equal(await execute(`return document.querySelector('nextjs-portal')?.shadowRoot?.querySelector('[data-issues-open]')?.innerText || '';`), '', 'No startup or hydration issues');
  await writeFile(screenshot, Buffer.from(await request(`/session/${session}/screenshot`, undefined, 'GET'), 'base64'));
  console.log('PASS native startup, collapsed panels, and hydration');

  const ipc = await execute(`const done = arguments[arguments.length - 1];
    Promise.all([
      window.__TAURI_INTERNALS__.invoke('list_packages'),
      window.__TAURI_INTERNALS__.invoke('workspace_request', {area:'ai',action:'connection',body:null})
    ]).then(([catalog, ai]) => done({packages:catalog.packages.map(p=>p.id),ai:ai.ok})).catch(e => done({error:String(e)}));`, [], true);
  assert.deepEqual(ipc.packages.sort(), ['harness', 'lerobot', 'slam']);
  assert.equal(ipc.ai, true, 'Native AI adapter responds');
  const socket = await execute(`const done = arguments[arguments.length - 1];
    window.__TAURI_INTERNALS__.invoke('workspace_info').then(info => {
      const ws = new WebSocket(info.socketEndpoint);
      let settled = false;
      const finish = result => { if (settled) return; settled=true; clearTimeout(timer); ws.close(); done(result); };
      const timer = setTimeout(() => finish(false), 5000);
      ws.onopen = () => finish(true);
      ws.onerror = () => finish(false);
    }).catch(() => done(false));`, [], true);
  assert.equal(socket, true, 'Authenticated robot WebSocket accepts the actual dev-server origin');
  const packages = await execute(`const done=arguments[arguments.length-1];
    Promise.all([
      window.__TAURI_INTERNALS__.invoke('package_download_status'),
      window.__TAURI_INTERNALS__.invoke('preview_package_model',{packageId:'lerobot',repoId:'../escape',revision:null}).then(()=>false,()=>true),
      window.__TAURI_INTERNALS__.invoke('download_package_model',{planId:'unreviewed'}).then(()=>false,()=>true),
      window.__TAURI_INTERNALS__.invoke('install_package',{id:'slam',action:'install'}).then(()=>false,()=>true)
    ]).then(([status,badRepo,unreviewed,planned])=>done({running:status.running,badRepo,unreviewed,planned})).catch(e=>done({error:String(e)}));`,[],true);
  assert.equal(packages.running,false); assert.equal(packages.badRepo,true); assert.equal(packages.unreviewed,true); assert.equal(packages.planned,true);
  if (process.env.SOURCCEY_TEST_MODEL_PREVIEW === '1') {
    const preview=await execute(`const done=arguments[arguments.length-1];
      window.__TAURI_INTERNALS__.invoke('preview_package_model',{packageId:'lerobot',repoId:'lerobot/smolvla_base',revision:null})
        .then(p=>done({revision:p.revision,type:p.policyType,bytes:p.totalBytes,files:p.files.length})).catch(e=>done({error:String(e)}));`,[],true);
    assert.match(preview.revision,/^[a-f0-9]{40}$/); assert.equal(preview.type,'smolvla'); assert(preview.bytes>0); assert(preview.files>0);
    console.log('PASS live public model review via native Rust, without downloading weights');
  }
  if (process.env.SLAM_TEST_PORT) {
    const spatial = await execute(`const done=arguments[arguments.length-1];
      window.__TAURI_INTERNALS__.invoke('connect_slam_package',{port:arguments[0]})
      .then(()=>window.__TAURI_INTERNALS__.invoke('workspace_request',{area:'robots',action:'tool',body:{name:'get_slam_status',arguments:{}}}))
      .then(result=>done(result)).catch(e=>done({error:String(e)}));`,[Number(process.env.SLAM_TEST_PORT)],true);
    assert.equal(spatial.ok,true);assert.equal(spatial.data.tracking,'waiting');assert.equal(spatial.data.usablePose,null);
    await execute(`const done=arguments[arguments.length-1];window.__TAURI_INTERNALS__.invoke('disconnect_slam_package').then(()=>done(true),e=>done(String(e)));`,[],true);
    console.log('PASS actual SLAM service connection and owner chat status tool, without movement');
  }
  // Use the real external HTTP boundary from Node; the webview deliberately has no CORS access.
  const credentials=await execute(`const done=arguments[arguments.length-1];
    (async()=>{const invoke=window.__TAURI_INTERNALS__.invoke;return {info:await invoke('workspace_info'),full:await invoke('workspace_request',{area:'robots',action:'tokens',body:{}}),read:await invoke('workspace_request',{area:'robots',action:'tokens',body:{scope:'robots:read'}})};})().then(done,e=>done({error:String(e)}));`,[],true);
  const headers={Authorization:'Bearer '+credentials.full.data.token};
  const catalog=await (await fetch(credentials.info.origin+'/api/v1/tools',{headers})).json();
  const call=async(name,token=credentials.full.data.token)=>fetch(credentials.info.origin+'/api/v1/tools/call',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({name,arguments:{}})});
  const packageResult=await (await call('list_packages')).json();
  const aiResult=await (await call('get_ai_connections')).json();
  const denied=await call('desktop_update',credentials.read.data.token);
  const mcp=await (await fetch(credentials.info.origin+'/mcp',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_package_progress',arguments:{}}})})).json();
  const toolApi={scope:credentials.full.data.scope,tools:catalog.tools.map(t=>t.name),packages:packageResult.packages.map(p=>p.id),secret:JSON.stringify(aiResult).includes('apiKey'),denied:denied.status,mcpError:mcp.result.isError};
  assert.equal(toolApi.scope,'workspace:control');
  for(const name of ['install_package','desktop_update','drive_robot','slam_api','get_robot_camera'])assert(toolApi.tools.includes(name),name);
  assert.deepEqual(toolApi.packages.sort(),['harness','lerobot','slam']);
  assert.equal(toolApi.secret,false);assert.equal(toolApi.denied,403);assert.equal(toolApi.mcpError,false);
  console.log('PASS real native API/MCP tools, package services, redacted AI connections and read-only boundaries');
  console.log('PASS real package IPC, download boundaries, AI adapter, and authenticated robot WebSocket');

  await click('Open navigation');
  await click('Settings');
  await writeFile(join(tmpdir(),'sourccey-native-settings.png'),Buffer.from(await request(`/session/${session}/screenshot`,undefined,'GET'),'base64'));
  await click('Updates');
  await waitFor(`return document.querySelector('[aria-labelledby="updates-title"]').open;`);
  assert.equal(await execute(`return document.querySelector('[aria-labelledby="updates-title"]').innerText.includes('Check for updates');`),true);
  await click('Close updates');
  await click('Packages');
  await waitFor(`return document.querySelector('[aria-labelledby="packages-title"]').open && document.querySelectorAll('.package-card').length === 3;`);
  assert.equal(await execute(`return document.querySelector('[aria-labelledby="packages-title"]').innerText.includes('Open Sourccey Desktop');`), false);
  await writeFile(join(tmpdir(),'sourccey-native-package-catalog.png'),Buffer.from(await request(`/session/${session}/screenshot`,undefined,'GET'),'base64'));
  await click('Manage LeRobot');
  await waitFor(`return !!document.querySelector('[aria-label="LeRobot models"]');`);
  await writeFile(join(tmpdir(),'sourccey-native-packages.png'),Buffer.from(await request(`/session/${session}/screenshot`,undefined,'GET'),'base64'));
  await click('Close packages');
  await click('Close settings');
  await click('Open navigation');
  await click('LLMs');
  await waitFor(`return document.querySelector('[aria-labelledby="ai-title"]').open;`);
  assert.equal(await execute(`return document.querySelector('#ai-provider').value;`), 'local');
  assert.equal(await execute(`return document.querySelector('.provider-connect').disabled;`), false, 'Local is the default provider');
  await execute(`const select=document.querySelector('#ai-provider'); select.value='claude'; select.dispatchEvent(new Event('change',{bubbles:true}));`);
  await waitFor(`return document.querySelector('[aria-labelledby="ai-title"]').innerText.includes('claude auth login');`);
  assert.equal(await execute(`return !!document.querySelector('#provider-api-key');`), false, 'Subscription flow does not request a key or token');
  if (process.env.EXPECT_MISSING_CLAUDE === '1') {
    await click('Connect Claude Code');
    await waitFor(`return document.querySelector('[aria-labelledby="ai-title"] [role="alert"]')?.innerText.includes('Install the official Claude Code client');`);
  }
  await writeFile(join(tmpdir(), 'sourccey-ai-connections.png'), Buffer.from(await request(`/session/${session}/screenshot`, undefined, 'GET'), 'base64'));
  await execute(`const select=document.querySelector('#ai-provider'); select.value='chatgpt'; select.dispatchEvent(new Event('change',{bubbles:true}));`);
  await waitFor(`return document.querySelector('[aria-labelledby="ai-title"]').innerText.includes('approved Sign in with ChatGPT');`);
  assert.equal(await execute(`return !!document.querySelector('.provider-connect');`), false);
  await click('Close AI connections');
  await click('Open robotics');
  await waitFor(`return !!document.querySelector('#robot-panel');`);
  assert.equal(await execute(`return document.querySelector('[aria-label="Move forward"]').disabled;`), true);
  await click('Status');
  await click('Actions');
  await click('Events');
  assert.equal(await execute(`return document.querySelector('[aria-label="Robot workspace"]').querySelectorAll('[role="tab"]').length;`),2);
  await click('LeRobot package');
  assert.equal(await execute(`return [...document.querySelectorAll('button')].filter(b=>b.innerText.trim()==='Start teleop').length;`),0);
  await click('Close robotics');
  console.log('PASS native dialogs, robot tabs, and disabled execution without a robot');

  await click('Discover robots');
  await waitFor(`return document.body.innerText.includes('No robots found') || !!document.querySelector('.discovery-results .connect-button');`);
  assert.equal(await execute(`return !!document.querySelector('[role="alert"]')?.innerText;`), false, 'Discovery completes without a connection error');
  assert.equal(await execute(`return document.querySelector('nextjs-portal')?.shadowRoot?.querySelector('[data-issues-open]')?.innerText || '';`), '', 'No native UI development issues');
  console.log('PASS native LAN discovery');
  console.log(`Native screenshot: ${screenshot}`);
} finally {
  if (session) await request(`/session/${session}`, undefined, 'DELETE');
}

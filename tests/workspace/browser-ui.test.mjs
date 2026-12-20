// Run after bun run build. Tests the static bundle with mocked native IPC, never real keys or packages.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  try {
    const file = join(process.cwd(), 'out', pathname.endsWith('/') ? `${pathname}index.html` : pathname);
    response.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
    response.end(await readFile(file));
  } catch { response.writeHead(404); response.end('Not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const executablePath = process.env.CHROME_PATH || chromium.executablePath();
const browser = await chromium.launch({ ...(existsSync(executablePath) ? { executablePath } : { channel: process.platform === 'win32' ? 'msedge' : 'chrome' }), headless: true, args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(({ frame }) => {
  const state = window.__workspaceTest = { calls: [], updateFailure: 'check', connected: false, installed: false, installAttempts: 0, hasRobot: false, stale: false, active: null, actions: [], events: [], download: {running:false,status:"",downloadedBytes:0,totalBytes:0}, packageModels: [], slamConnected:false, visuals:[] };
  const connection = () => ({ connected: true, provider: 'codex', model: 'codex-test', connections: [{ provider: 'codex', model: 'codex-test', models: [{ id: 'codex-test', name: 'Test Codex' }] }], tools: [] });
  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => 1, unregisterCallback: () => {},
    invoke: async (command, args = {}) => {
      state.calls.push({ command, args });
      if (command === 'agent_setup') {
        if(args.action==='probe')return args.provider==='codex'?'ready':state.claudeInstalled?'login':'missing';
        if(args.action==='install'){state.claudeInstalled=true;return 'installed';}
        if(args.action==='login')throw 'Sign-in was not completed.';
        return 'cancelled';
      }
      if (command === 'desktop_updates') {
        if (state.updateFailure === args.action) throw Error('Test update network/signature failure');
        if (args.action === 'check') return {status:'available',currentVersion:'0.1.4',version:'0.1.5',notes:'Improved robot controls'};
        if (args.action === 'download') return {status:'ready',version:'0.1.5'};
        throw Error('Release manual controls before installing a desktop update.');
      }
      if (command === 'workspace_info') return { origin: 'http://127.0.0.1:9999', endpoint: 'ws://127.0.0.1:9999/ws', socketEndpoint: 'ws://127.0.0.1:9999/ws?token=test' };
      if (command === 'workspace_request') {
        if (args.area === 'camera') {
          const camera = state.camera ??= {connected:false,armed:false,running:false,frames:0};
          if(args.action==='connect') camera.connected=true;
          if(args.action==='arm') Object.assign(camera,{armed:true,running:!args.body.delegate});
          if(args.action==='frame') camera.frames++;
          if(args.action==='stop') Object.assign(camera,{armed:false,running:false});
          return {ok:true,data:{...camera}};
        }
        if (args.area === 'robots') {
          if (args.action !== 'tool') return { ok: true, data: { bridges: [] } };
          const { name, arguments: input } = args.body;
          if (name === 'get_robot_observations') return { ok:true, data: { robotId:'lan-test', lerobotInstalled:state.installed, executionTransport:true, activeOperation:state.active, actions:state.actions, events:state.events, connection: {
            ipAddress:'192.168.1.20', status:state.stale?'stale':'connected', commandsEnabled:!state.stale, hostControl:{actions_enabled:true,owner:"lan"}, commandPort:5555, observationPort:5556, protocolVersion:1, observationsReceived:144, observationAgeSeconds:state.stale?4:0.03,
            observation:{state:{'left_shoulder_pan.pos':12.5,'left_gripper.pos':22,'right_shoulder_pan.pos':-3,'z.pos':20,'x.vel':0,'y.vel':0,'theta.vel':0},cameras:[{name:'front_left',imageAvailable:true,jpegBytes:200}],telemetry:{capabilities:{base_ready:true,lift_ready:true,joint_units:"normalized",arms:{left:{ready:true},right:{ready:true}}},battery:{state_of_charge:75,voltage:12.6},imu:{temperature_c:24},lidar:{healthy:true,scan:{points:[[90,2,100],[180,1,90]]}}},packetBytes:2048}
          } } };
          if (name === 'get_harness_context') return {ok:true,data:{slamAssociation:state.harnessSourceMismatch ? {status:'not_verified',reason:'SLAM is receiving a different robot.'} : {status:'verified',method:'adapter_address',reason:'Synthetic matching live robot source.'}}};
          if (name === 'get_harness_visuals') {
            if (state.harnessPollOffline) throw Error('Synthetic preview polling outage');
            return {ok:true,data:{visuals:state.visuals.map(({jpegBase64,...v})=>({...v,ageSeconds:(Date.now()-v.createdAt)/1000})).filter(v=>v.ageSeconds<v.expiresAfterSeconds)}};
          }
          if (name === 'capture_harness_camera') { const v={kind:'camera',visualId:`camera-${Date.now()}`,robotId:'lan-test',createdAt:Date.now(),ageSeconds:0,expiresAfterSeconds:state.harnessTtl || 120,evidenceAgeSeconds:.1,evidenceAgeBasis:'receipt',previewOnly:true,coordinateFrame:'image_normalized',camera:input.camera,jpegBase64:frame,markers:[],note:'Synthetic captured frame'};state.visuals=[v,...state.visuals];return {ok:true,data:v}; }
          if (name === 'annotate_harness_camera') {const v=state.visuals.find(v=>v.visualId===input.visual_id);v.markers=input.markers;return {ok:true,data:v};}
          if (name === 'get_harness_visual') {const v=state.visuals.find(v=>v.visualId===input.visual_id);return {ok:true,data:{...v,ageSeconds:(Date.now()-v.createdAt)/1000}};}
          if (name === 'clear_harness_visuals') {state.visuals=[];return {ok:true,data:{status:'cleared'}};}
          if (name === 'preview_harness_route') {
            if (state.harnessSourceMismatch) return {ok:false,data:{error:'SLAM is receiving a different robot.'}};
            const v={kind:'route',visualId:'route-test',robotId:'lan-test',createdAt:Date.now(),ageSeconds:0,expiresAfterSeconds:120,evidenceAgeSeconds:.1,evidenceAgeBasis:'acquisition',previewOnly:true,coordinateFrame:'map',mapSourceId:'synthetic',revision:2,goal:[input.goal_x,input.goal_y],pose:{x:0,y:0},path:[[0,0],[input.goal_x,input.goal_y]],robotAssociation:'verified',note:'Synthetic route preview only'};state.visuals=[v,...state.visuals];return {ok:true,data:v};
          }
          if (name === 'get_robot_camera') return {ok:true,data:{jpegBase64:frame,observedAt:Date.now()/1000,camera:input.camera}};
          if (name === 'list_lerobot_datasets') return {ok:true,data:[{name:'Fold towel',repo_id:'vulcan-studio/towel',path:'/tmp/test-dataset',total_episodes:3}]};
          if (name === 'list_lerobot_models') return {ok:true,data:[{id:'policy',name:'Towel policy',model_path:'/tmp/test-model'}]};
          if (name.startsWith('start_lerobot') && !state.installed) return {ok:false,data:{error:'Install the LeRobot package before using this tool.'}};
          if (name === 'start_lerobot_teleop') state.active='teleop';
          if (name === 'start_lerobot_replay') state.active='replay';
          if (name === 'start_lerobot_policy') state.active='policy';
          if (name === 'stop_robot') state.active=null;
          const event={id:String(state.events.length),at:Date.now(),operation:name,status:'accepted',detail:input};
          state.actions.push(event);state.events.push(event);
          return {ok:true,data:{status:name==='stop_robot'?'stop_sent':'sent',robotId:'lan-test'}};
        }
        if (args.action === 'models') return {ok:true,data:{models:[{id:'codex-test',name:'Test Codex'}]}};
        if (args.action === 'connect') { state.connected = true; return { ok: true, data: connection() }; }
        if (args.action === 'disconnect') { state.connected = false; return { ok: true, data: { connected: false } }; }
        if (args.action === 'chat') return { ok: true, data: { message: 'Hello from the test model.', tools: state.chatVisual ? [{name:'preview_harness_route',result:state.chatVisual}] : [] } };
        return { ok: true, data: state.connected ? connection() : { connected: false, connections: [] } };
      }
      if (command === 'connect_slam_package') { if(args.port===17411) throw new Error('SLAM is not available on port 17411'); state.slamConnected=true; return; }
      if (command === 'disconnect_slam_package') { state.slamConnected=false; return; }
      if (command === 'open_slam_package') return;
      if (command === 'package_download_status') return state.download;
      if (command === 'preview_package_model') {
        if (args.repoId === 'invalid/model') throw new Error('This is not a LeRobot policy');
        return {id:'reviewed-model',repoId:args.repoId,revision:'a'.repeat(40),policyType:'act',totalBytes:4096,availableBytes:999999999,files:[{path:'config.json',size:96},{path:'model.safetensors',size:4000}],license:'apache-2.0',inputFeatures:{'observation.state':{shape:[14]}},outputFeatures:{action:{shape:[14]}}};
      }
      if (command === 'download_package_model') { state.download={running:true,status:'downloading',repoId:'test/policy',downloadedBytes:1024,totalBytes:4096,currentFile:'model.safetensors'}; return; }
      if (command === 'cancel_package_download') { state.download={...state.download,running:false,status:'cancelled',error:'Download cancelled. Retry to resume.'}; return; }
      if (command === 'retry_package_download') { state.download={...state.download,running:false,status:'completed',downloadedBytes:4096}; state.packageModels=[{id:'model-1',name:'test/policy',repoId:'test/policy',revision:'a'.repeat(40),policyType:'act',totalBytes:4096,status:'downloaded',model_path:'/tmp/downloaded-policy',compatibility:'requires_robot_check'}]; return; }
      if (command === 'remove_package_model') { state.packageModels=[]; return; }
      if (command === 'list_packages') return { schemaVersion: 1, packages: [
        { id: 'lerobot', name: 'LeRobot', description: 'Calibration and teleoperation.', platforms: ['linux', 'macos', 'windows'], driver: 'lerobot', models:state.packageModels,runtime:{version:'vulcan/0.6.0',revision:'b'.repeat(40),development:true},aiEngineInstalled:false,canRemove:false,status: state.installed ? 'installed' : 'available' },
        { id: 'slam', name: 'Sourccey SLAM', description: 'Mapping, localization, and spatial memory.', platforms: ['linux', 'macos', 'windows'], driver: null, integration:'local-service',status:state.slamConnected?'connected':'available',connection:{port:7410,connected:state.slamConnected,summary:{tracking:'waiting'}} },
      ] };
      if (command === 'install_package') {
        state.installAttempts++;
        if (state.installAttempts === 1) throw new Error('Test installer is offline. Retry.');
        state.installed = true;
        return;
      }
      if (command === 'desktop_setup_progress') return { running: false, status: state.installed ? 'success' : null, percent: state.installed ? 100 : 0, log: [] };
      if (command.startsWith('plugin:event|')) return 1;
      if (command === 'get_desktop_environment_settings') throw new Error('No custom settings');
      return null;
    },
  };
  class MockSocket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor() { super(); setTimeout(() => this.onopen?.(), 0); }
    send(raw) {
      const data = JSON.parse(raw);
      const robot={id:'lan-test',name:'Sourccey',model:'Mobile manipulator',battery:75,latency:12,temperature:24,signal:90,readOnly:false,bridgeId:'desktop-lan',ipAddress:'192.168.1.20',commandPort:5555,observationPort:5556};
      if (data.type === 'discover') setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'discovered', robots: state.hasRobot?[robot]:[] }) }), 0);
      if (data.type === 'connect' && state.rejectOnce) {
        state.rejectOnce = false;
        setTimeout(() => this.onmessage?.({data:JSON.stringify({type:'error',message:'Expired discovery result.'})}),0);
        return;
      }
      if (data.type === 'connect') { setTimeout(() => this.onmessage?.({ data:JSON.stringify({type:'connected',robotId:'lan-test'}) }),0); this.timer=setInterval(()=>this.onmessage?.({data:JSON.stringify({type:'telemetry',robot})}),1000); }
      if (data.type === 'disconnect') setTimeout(()=>this.onmessage?.({data:JSON.stringify({type:'disconnected',robotId:'lan-test'})}),0);
    }
    close() { this.readyState = 3; clearInterval(this.timer); }
  }
  window.WebSocket = MockSocket;
}, {frame:(await readFile(new URL("./fixtures/camera.jpg",import.meta.url))).toString("base64")});
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.getByRole('button', { name: 'Discover robots', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Message your robot' }).count(), 0);
  await page.waitForFunction(()=>document.querySelectorAll('#workspace-navigation').length===1);
  assert.equal(await page.locator('#workspace-navigation').isVisible(), false);
  if(!await page.locator('#workspace-navigation').isVisible()) await page.getByRole('button',{name:'Open navigation',exact:true}).click();
  assert.equal(await page.locator('#workspace-navigation').isVisible(),true);
  await page.getByRole('button',{name:'Close navigation',exact:true}).click();
  assert.equal(await page.locator('#workspace-navigation').isVisible(),false);
  const startup = await page.evaluate(() => window.__workspaceTest.calls.map(c => c.command));
  assert(!startup.some(c => ['setup_check', 'setup_run', 'install_package', 'desktop_update_check'].includes(c)), 'No installation or update gate on startup');
  await page.screenshot({ path: join(tmpdir(), 'sourccey-workspace.png') });
  await page.waitForFunction(() => window.__workspaceTest.calls.some(c => c.command === 'desktop_updates' && c.args.action === 'check'), null, { timeout: 20000 });
  assert.equal(await page.getByRole('button',{name:'Review update',exact:true}).count(),0,'Background network failure stays quiet');
  assert.equal(await page.getByRole('dialog',{name:'Update',exact:true}).isVisible(),false,'Checks do not open a dialog');
  await page.evaluate(() => { window.__workspaceTest.updateFailure=''; window.dispatchEvent(new Event('online')); });
  await page.getByRole('button',{name:'Review update',exact:true}).waitFor();
  const updateActions = await page.evaluate(() => window.__workspaceTest.calls.filter(c => c.command === 'desktop_updates').map(c => c.args.action));
  assert(updateActions.every(action => action === 'check'),'Automatic checks never download or install');
  await page.getByRole('button',{name:'Review update',exact:true}).click();
  const updates=page.getByRole('dialog',{name:'Update',exact:true});
  await updates.getByRole('button',{name:'Check for updates',exact:true}).click();
  await updates.getByText('Version 0.1.5 · Installed 0.1.4',{exact:true}).waitFor();
  await updates.getByRole('button',{name:'Download update',exact:true}).click();
  await updates.getByRole('button',{name:'Install and restart',exact:true}).click();
  await updates.getByRole('alert').waitFor();
  assert((await updates.getByRole('alert').innerText()).includes('Release manual controls before installing a desktop update.'));
  await page.screenshot({path:join(tmpdir(), 'sourccey-updates.png')});
  await page.evaluate(()=>{window.__workspaceTest.updateFailure='check';});
  await updates.getByRole('button',{name:'Check for updates',exact:true}).click();
  await updates.getByRole('alert').filter({hasText:'Test update'}).waitFor();
  assert.equal(await updates.getByRole('button',{name:'Install and restart',exact:true}).count(),0,'A failed re-check must clear ready state');
  await page.evaluate(()=>{window.__workspaceTest.updateFailure='';});
  await updates.getByRole('button',{name:'Check for updates',exact:true}).click();
  await page.evaluate(()=>{window.__workspaceTest.updateFailure='download';});
  await updates.getByRole('button',{name:'Download update',exact:true}).click();
  await updates.getByRole('alert').filter({hasText:'Test update'}).waitFor();
  assert.equal(await updates.getByRole('button',{name:'Install and restart',exact:true}).count(),0,'A failed download must never enable installation');
  await page.evaluate(()=>{window.__workspaceTest.updateFailure='';});
  await updates.getByRole('button',{name:'Download update',exact:true}).click();
  await updates.getByRole('button',{name:'Install and restart',exact:true}).waitFor();

  await updates.getByRole('button',{name:'Close updates',exact:true}).click();
  await page.getByRole('button',{name:'Close settings',exact:true}).click();
  const checksBefore = await page.evaluate(() => window.__workspaceTest.calls.filter(c => c.command === 'desktop_updates' && c.args.action === 'check').length);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  assert.equal(await page.evaluate(() => window.__workspaceTest.calls.filter(c => c.command === 'desktop_updates' && c.args.action === 'check').length), checksBefore, 'Background checks preserve a verified download');
  console.log('PASS quiet automatic checks, update notice, verified-ready download, and blocked install retry');

  await page.getByRole('button', { name: 'Discover robots', exact: true }).click();
  await page.getByRole('heading', { name: 'No robots found' }).waitFor();
  await page.getByRole('button', { name: 'Search again' }).click();
  await page.getByRole('heading', { name: 'No robots found' }).waitFor();
  console.log('PASS first launch and empty discovery with retry');
  await page.evaluate(()=>{window.__workspaceTest.hasRobot=true;window.__workspaceTest.rejectOnce=true;});
  await page.getByRole('button',{name:'Search again'}).click();
  await page.getByRole('button',{name:'Connect',exact:true}).click();
  await page.getByText('Expired discovery result.').waitFor();
  assert.equal(await page.getByRole('button',{name:'Connect',exact:true}).isEnabled(),true);
  await page.getByRole('button',{name:'Connect',exact:true}).click();
  await page.getByRole('button',{name:'Connect an agent'}).waitFor();
  await page.locator('.connected-row').waitFor();
  await page.screenshot({path:join(tmpdir(),'desktop-chat.png')});
  await page.getByRole('button',{name:'Show robot details',exact:true}).click();
  const robot=page.getByRole('dialog',{name:'Sourccey',exact:true});
  await robot.getByLabel("Robot section").selectOption("cameras");
  await robot.getByAltText('Front left robot camera').waitFor();
  await robot.getByLabel("Robot section").selectOption("qa");
  await robot.getByRole('heading',{name:'Hardware checks'}).waitFor();
  await robot.getByLabel("Robot section").selectOption("calibration");
  await robot.getByRole('heading',{name:'Calibration readiness'}).waitFor();
  await robot.getByLabel("Robot section").selectOption("drive");
  await robot.getByRole('button',{name:'Move forward',exact:true}).waitFor();
  await robot.getByRole('button',{name:'Enable controls',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('[aria-label="Move forward"]').disabled);
  await robot.getByRole('button',{name:'Start view',exact:true}).click();
  await robot.getByAltText('Front left robot camera').waitFor();
  await robot.getByRole('button',{name:'Move forward',exact:true}).click();
  await page.waitForFunction(()=>window.__workspaceTest.calls.some(c=>c.args?.body?.name==='drive_robot'));
  assert.equal(await page.evaluate(()=>window.__workspaceTest.installed),false);
  assert.equal(await robot.getByRole('tab',{name:'LeRobot',exact:true}).count(),0);
  assert.equal(await robot.getByLabel('Robot section').locator('option').count(),8);
  await robot.getByRole('button',{name:'Lift up',exact:true}).click();
  await robot.locator('.robot-servo-controls > summary').click();
  await robot.getByRole('button',{name:'Increase shoulder_pan',exact:true}).click();
  await page.waitForFunction(()=>window.__workspaceTest.calls.some(c=>c.args?.body?.name==='step_robot_joint'));
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.some(c=>c.command==='install_package')),false,'Built-in driving never requests LeRobot installation');
  await robot.getByLabel("Robot section").selectOption("teleoperator");
  assert.equal(await robot.getByLabel("Robot section").inputValue(),"teleoperator");
  await robot.getByText('Teleoperator requires GPT-6.3 Astra').waitFor();
  assert.equal(await robot.getByRole('button',{name:'Preview'}).count(),0);
  await robot.getByLabel('OpenAI API key').fill('fixture-only');
  await robot.getByRole('button',{name:'Connect',exact:true}).click();
  assert(await robot.getByRole('button',{name:'Start teleoperator'}).isDisabled());
  await robot.getByRole('button',{name:'Preview',exact:true}).click();
  await robot.getByText('Local preview').waitFor();
  assert.equal(await page.evaluate(()=>window.__workspaceTest.camera.frames),0);
  await robot.getByLabel('Wheel gestures').fill('Peace sign = turn left');
  await page.screenshot({path:join(tmpdir(),'vulcan-teleoperator.png')});
  await robot.getByRole('button',{name:'Start teleoperator'}).click();
  await page.waitForFunction(()=>window.__workspaceTest.camera.frames>=2);
  assert(await page.evaluate(()=>window.__workspaceTest.calls.some(c=>c.args.action==='frame'&&c.args.body.pose.length===768&&c.args.body.jpeg.startsWith('/9j/'))));
  await robot.getByRole('button',{name:'Stop teleoperator'}).click();
  await robot.getByLabel('Allow agent start via MCP').check();
  await robot.getByRole('button',{name:'Allow agent start',exact:true}).click();
  await robot.getByText('Waiting for agent').waitFor();
  await robot.getByLabel("Robot section").selectOption("status");
  await page.waitForFunction(()=>!window.__workspaceTest.camera.armed);
  await robot.getByLabel("Robot section").selectOption("teleoperator");
  await robot.getByRole('button',{name:'Preview',exact:true}).click();
  await robot.getByText('Local preview').waitFor();
  await robot.getByRole('button',{name:'Start teleoperator'}).click();
  await robot.getByRole('button',{name:'Stop teleoperator'}).waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await page.waitForFunction(()=>!window.__workspaceTest.camera.armed && !document.querySelector('.operator-video video').srcObject);
  await robot.getByLabel("Robot section").selectOption("status");
  console.log('PASS Astra gate, local camera preview, frame sampling, delegation, blur and tab teardown');
  await robot.getByText("Telemetry and history").click();
  await robot.getByRole('tab',{name:'Observations',exact:true}).waitFor();
  await robot.getByText('12.50',{exact:true}).waitFor();
  await robot.getByRole('tab',{name:'Actions',exact:true}).click();
  await robot.getByText('Drive robot',{exact:true}).first().waitFor();
  await robot.getByText('Step robot joint',{exact:true}).waitFor();
  await robot.getByRole('tab',{name:'Events',exact:true}).click();
  await robot.getByText('Drive robot',{exact:true}).first().waitFor();
  await robot.getByLabel("Robot section").selectOption("drive");
  await robot.locator('summary[aria-label="LeRobot package"]').click();
  assert.equal(await robot.getByRole('button',{name:'Start teleop',exact:true}).count(),0);
  await robot.getByText('LeRobot adds leader-arm teleoperation, dataset replay and AI policies. Drive and Status are built in.',{exact:true}).waitFor();
  await page.screenshot({path:join(tmpdir(), 'sourccey-robot-package-required.png')});
  await robot.getByRole('button',{name:'Open packages',exact:true}).click();
  await page.getByRole('heading',{name:'Packages',exact:true}).waitFor();
  assert.equal(await robot.isVisible(),false,'Package management closes the robot drawer');
  await page.getByRole('button',{name:'Close packages',exact:true}).click();
  await page.getByRole('button',{name:'Close settings',exact:true}).click();
  await page.getByRole('button',{name:'Show robot details',exact:true}).click();
  await robot.getByLabel("Robot section").selectOption("drive");
  await page.waitForFunction(()=>{const image=document.querySelector('img[alt="Front left robot camera"]');return image?.complete&&image.naturalWidth>0;});
  await page.screenshot({path:join(tmpdir(), 'sourccey-robot-panel.png')});
  await page.evaluate(()=>{window.__workspaceTest.stale=true;});
  await page.waitForFunction(()=>document.querySelector('[aria-label="Move forward"]').disabled);
  assert.equal(await robot.getByRole('button',{name:'Stop robot',exact:true}).isEnabled(),true);
  await robot.getByRole('button',{name:'Stop robot',exact:true}).click();
  await page.evaluate(()=>{window.__workspaceTest.stale=false;});
  const movementCalls = () => page.evaluate(()=>window.__workspaceTest.calls.filter(c=>['drive_robot','step_robot_joint','start_lerobot_policy'].includes(c.args?.body?.name)).length);
  const beforeHelpers=await movementCalls();
  await robot.getByLabel("Robot section").selectOption("images");
  await robot.locator('.harness-panel > summary').click();
  await robot.getByRole('status',{name:'Robot map association'}).getByText('Robot source verified',{exact:true}).waitFor();
  await robot.getByRole('button',{name:'Capture snapshot',exact:true}).click();
  await robot.locator('.harness-camera').waitFor();
  await robot.getByLabel('Preview freshness').getByText(/Historical snapshot/).waitFor();
  await robot.getByLabel('Preview freshness').getByText(/Expires in/).waitFor();
  await robot.getByRole('textbox',{name:'Harness marker label',exact:true}).fill('Suggested target');
  await robot.locator('.harness-camera').focus();await page.keyboard.press('Enter');
  await robot.locator('.harness-marker-point').getByText('1. Suggested target',{exact:true}).waitFor();
  await page.evaluate(()=>window.__workspaceTest.visuals[0].markers.push({kind:'box',label:'Model suggestion',x:0.1,y:0.2,width:0.3,height:0.4}));
  await robot.locator('.harness-marker-box').getByText('2. Model suggestion',{exact:true}).waitFor();
  await page.screenshot({path:'/tmp/sourccey-harness-camera.png'});
  await robot.getByRole('spinbutton',{name:'Map target X',exact:true}).fill('1');
  await robot.getByRole('spinbutton',{name:'Map target Y',exact:true}).fill('2');
  await robot.getByRole('button',{name:'Preview SLAM route',exact:true}).click();
  await robot.getByRole('img',{name:'SLAM route preview in map coordinates; no movement executed',exact:true}).waitFor();
  assert.equal(await robot.locator('.harness-scale-bar').count(),1);
  const projected = await robot.locator('.harness-route polyline').getAttribute('points');
  const [start,end] = projected.split(' ').map(p=>p.split(',').map(Number));
  assert(Math.abs(Math.abs((end[1]-start[1])/(end[0]-start[0]))-2)<.001,'Map X/Y use the same scale');
  await page.screenshot({path:'/tmp/sourccey-harness-route.png'});
  assert.equal(await movementCalls(),beforeHelpers,'Harness previews do not dispatch motion');
  await robot.getByRole('button',{name:'Clear previews',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.harness-visual').length===0);
  await page.evaluate(()=>{window.__workspaceTest.harnessSourceMismatch=true;});
  await robot.getByRole('status',{name:'Robot map association'}).getByText('Robot source not verified',{exact:true}).waitFor();
  assert.equal(await robot.getByRole('button',{name:'Preview SLAM route',exact:true}).isDisabled(),true);
  await page.evaluate(()=>{window.__workspaceTest.harnessSourceMismatch=false;window.__workspaceTest.harnessTtl=1;});
  await robot.getByRole('button',{name:'Capture snapshot',exact:true}).click();
  await robot.locator('.harness-camera').waitFor();
  await page.evaluate(()=>{window.__workspaceTest.harnessPollOffline=true;});
  await robot.getByRole('status').filter({hasText:'Preview expired.'}).waitFor();
  assert.equal(await robot.locator('.harness-camera').count(),0,'Expired images are removed even without polling');
  assert.equal(await robot.getByRole('textbox',{name:'Harness marker label',exact:true}).count(),0);
  await page.evaluate(()=>{window.__workspaceTest.harnessPollOffline=false;window.__workspaceTest.harnessTtl=120;});
  await robot.getByRole('button',{name:'Clear previews',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.harness-visual').length===0);
  console.log('PASS exact-frame marker UI, SLAM route renderer, clear, and no helper motion');
  await robot.getByRole('button',{name:'Close robotics',exact:true}).click();
  console.log('PASS robot observations, cameras, actions/events, package gate, and stale-link controls');
  if(!await page.locator('#workspace-navigation').isVisible()) await page.getByRole('button',{name:'Open navigation',exact:true}).click();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Packages', exact: true }).click();
  const packages = page.getByRole('dialog');
  await packages.getByRole('heading', { name: 'Packages', exact: true }).waitFor();
  assert.equal(await packages.getByText('Coming soon', { exact: true }).count(), 0);
  assert.equal(await packages.getByRole('heading',{name:'Robot Harness',exact:true}).count(),0);
  await packages.getByRole('button',{name:'Manage Sourccey SLAM',exact:true}).click();
  assert.equal(await packages.getByRole('heading',{name:'AI models',exact:true}).count(),0,'SLAM does not show LeRobot model controls');
  await packages.getByRole('spinbutton',{name:'SLAM port',exact:true}).fill('17411');
  await packages.getByRole('button',{name:'Connect SLAM',exact:true}).click();
  await packages.getByRole('alert').filter({hasText:'SLAM is not available'}).waitFor();
  await packages.getByRole('spinbutton',{name:'SLAM port',exact:true}).fill('7410');
  await packages.getByRole('button',{name:'Connect SLAM',exact:true}).click();
  await packages.getByRole('button',{name:'Open map',exact:true}).click();
  await packages.getByRole('button',{name:'Disconnect SLAM',exact:true}).click();
  await packages.getByRole('button',{name:'Connect SLAM',exact:true}).waitFor();
  console.log('PASS SLAM and LeRobot packages; Harness is built in');
  await packages.getByRole('button', { name: 'Install', exact: true }).click();
  await packages.getByRole('alert').filter({ hasText: 'Test installer is offline' }).waitFor();
  await packages.getByRole('button', { name: 'Install', exact: true }).click();
  await packages.getByText('Installed', { exact: true }).waitFor();
  await packages.getByRole('button', {name:'Manage LeRobot',exact:true}).click();
  await packages.getByRole('heading', {name:'AI models',exact:true}).waitFor();
  assert.equal(await packages.getByRole('button', {name:'Install AI engine',exact:true}).isEnabled(),true);
  await packages.getByRole('textbox',{name:'Policy repository',exact:true}).fill('invalid/model');
  await packages.getByRole('button',{name:'Review download',exact:true}).click();
  await packages.getByRole('alert').filter({hasText:'This is not a LeRobot policy'}).waitFor();
  await packages.getByRole('textbox',{name:'Policy repository',exact:true}).fill('test/policy');
  await packages.getByRole('button',{name:'Review download',exact:true}).click();
  await packages.getByLabel('Model download review').waitFor();
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.command==='download_package_model').length),0,'Review never starts a download');
  await page.screenshot({ path: join(tmpdir(), 'sourccey-packages.png') });
  await packages.getByLabel('Model download review').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(tmpdir(), 'sourccey-model-download-review.png') });
  await packages.getByRole('button',{name:'Download model · 4 KB',exact:true}).click();
  await packages.getByRole('button',{name:'Cancel download',exact:true}).click();
  await packages.getByRole('button',{name:'Retry download',exact:true}).click();
  await packages.getByText('Downloaded · Robot compatibility needs checking',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__workspaceTest.active),null,'Downloading never starts robot execution');
  await packages.getByRole('button',{name:'Remove test/policy',exact:true}).click();
  await packages.getByRole('button',{name:'Keep model',exact:true}).click();
  assert.equal(await packages.getByText('Downloaded · Robot compatibility needs checking',{exact:true}).count(),1);
  await packages.getByRole('button',{name:'Remove test/policy',exact:true}).click();
  await packages.getByRole('button',{name:'Remove model',exact:true}).click();
  await packages.getByText('No models downloaded yet.',{exact:true}).waitFor();
  console.log('PASS reviewed model downloads, cancel, retry, installed content, and explicit removal');
  await packages.getByRole('button', { name: 'Close packages' }).click();
  console.log('PASS package slots, failed installation, retry, and installed state');
  await page.getByRole('button',{name:'Close settings',exact:true}).click();
  await page.getByRole('button',{name:'Show robot details',exact:true}).click();
  await robot.getByLabel("Robot section").selectOption("drive");
  await robot.locator('summary[aria-label="LeRobot package"]').click();
  await page.waitForFunction(()=>{const input=document.querySelector('[aria-label="Left leader port"]');return input&&!input.matches(':disabled');});
  await robot.getByRole('textbox',{name:'Left leader port'}).fill('/dev/ttyACM0');
  await robot.getByRole('textbox',{name:'Right leader port'}).fill('/dev/ttyACM1');
  await robot.getByRole('button',{name:'Start teleop',exact:true}).click();
  await robot.getByRole('button',{name:'Teleop key w',exact:true}).waitFor();
  await robot.getByRole('button',{name:'Teleop key w',exact:true}).hover();
  await page.mouse.down(); await page.mouse.up();
  const releases = await page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name==='set_lerobot_teleop_keys'&&c.args.body.arguments.keys.length===0).length);
  await robot.locator('summary[aria-label="LeRobot package"]').click();
  await page.waitForFunction(count=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name==='set_lerobot_teleop_keys'&&c.args.body.arguments.keys.length===0).length>count,releases);
  await robot.locator('summary[aria-label="LeRobot package"]').click();
  await robot.getByRole('button',{name:'Stop robot',exact:true}).click();
  await page.waitForFunction(()=>window.__workspaceTest.active===null);
  await robot.getByRole('button',{name:'Replay',exact:true}).click();
  await robot.getByRole('textbox',{name:'Dataset repository'}).fill('vulcan-studio/towel');
  await robot.getByRole('button',{name:'Start replay',exact:true}).click();
  await page.waitForFunction(()=>window.__workspaceTest.active==='replay');
  await robot.getByRole('button',{name:'Stop robot',exact:true}).click();
  await robot.getByRole('button',{name:'AI policy',exact:true}).click();
  await robot.getByLabel('Policy path',{exact:true}).fill('/tmp/policy');
  await robot.getByRole('textbox',{name:'Policy task',exact:true}).fill('Fold the towel');
  await robot.getByRole('button',{name:'Start AI policy',exact:true}).click();
  await page.waitForFunction(()=>window.__workspaceTest.active==='policy');
  await robot.getByRole('button',{name:'Stop robot',exact:true}).click();
  await robot.getByRole('button',{name:'Close robotics',exact:true}).click();
  console.log('PASS installed LeRobot teleop, replay, policy, and stop flows');
  if(!await page.locator('#workspace-navigation').isVisible()) await page.getByRole('button',{name:'Open navigation',exact:true}).click();
  assert.equal(await page.title(),"Vulcan Studio");
  await page.getByRole("button",{name:"Vulcan Studio home"}).waitFor();
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: /API key/ }).count(), 0);
  assert.equal(await page.getByText('codex login').count(),0);
  await page.getByRole('button',{name:'Set up Claude Code'}).click();
  await page.getByRole('button',{name:'Install Claude Code'}).click();
  const openLogin=page.getByRole('button',{name:'Open Claude Code'});
  await openLogin.waitFor();
  await page.getByRole('button',{name:'Check again'}).click();
  await page.waitForFunction(()=>window.__workspaceTest.calls.filter(c=>c.command==='agent_setup'&&c.args.provider==='claude'&&c.args.action==='probe').length>=3);
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.some(c=>c.command==='agent_setup'&&c.args.action==='login')),false);
  await openLogin.click();
  await page.getByText('Sign-in was not completed.').waitFor();
  await openLogin.waitFor();
  await page.getByRole('button', { name: 'Connect Codex', exact: true }).click();
  await page.getByRole('dialog',{name:'Desktop agents'}).waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.find(c=>c.command==='workspace_request'&&c.args.area==='ai'&&c.args.action==='connect').args.body.provider),'codex');
  await page.evaluate(()=>{
    const v={kind:'route',visualId:'chat-route',robotId:'lan-test',createdAt:Date.now(),ageSeconds:0,expiresAfterSeconds:1.5,evidenceAgeSeconds:.1,evidenceAgeBasis:'acquisition',previewOnly:true,coordinateFrame:'map',revision:2,goal:[1,2],pose:{x:0,y:0},path:[[0,0],[1,2]],robotAssociation:'verified',note:'Synthetic chat route'};
    window.__workspaceTest.visuals=[v];window.__workspaceTest.chatVisual=v;
  });
  await page.getByRole('dialog',{name:'Desktop agents'}).waitFor({state:'hidden'});
  await page.getByRole('combobox',{name:'Chat model'}).waitFor();
  await page.getByRole('textbox', { name: 'Message your robot' }).fill('Hello');
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByText('Hello from the test model.', { exact: true }).waitFor();
  await page.locator('.tool-trace > summary').click();
  await page.getByRole('button',{name:'Show saved visual',exact:true}).click();
  await page.locator('.harness-route').waitFor();
  await page.getByRole('status').filter({hasText:'Preview expired.'}).waitFor();
  assert.equal(await page.locator('.harness-route').count(),0,'Chat previews expire without capturing again');
  assert(await page.evaluate(() => window.__workspaceTest.calls.some(c => c.command === 'workspace_request' && c.args.action === 'chat')));
  assert.deepEqual(errors, [], 'No browser runtime errors');
  console.log('PASS native provider connection and chat');
  await page.setViewportSize({ width: 840, height: 650 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  console.log('PASS compact desktop layout');
} catch(error) { console.error('Browser errors:',errors,await page.evaluate(()=>({calls:window.__workspaceTest.calls.filter(c=>c.args.area==='camera').map(c=>c.args.action).slice(-10),error:document.querySelector('.camera-operator [role=alert]')?.textContent,focus:document.hasFocus(),cam:window.__workspaceTest.camera}))); await page.screenshot({path:join(tmpdir(), 'sourccey-robot-test-failure.png')}); throw error; } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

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
// The SLAM profile maps reported normalized positions to the Mk V joint angles.
// A standalone Desktop checkout can run the same motor model in normalized units.
const profilePath=join(process.cwd(),"..","sourccey-slam","profiles","mk-v-parked.json");
const profile=existsSync(profilePath)?JSON.parse(await readFile(profilePath,"utf8")):{};
await page.addInitScript(({ frame,profile }) => {
  const state = window.__workspaceTest = { calls: [], updateFailure: 'check', connected: false, installed: false, installAttempts: 0, hasRobot: false, stale: false, active: null, actions: [], events: [], download: {running:false,status:"",downloadedBytes:0,totalBytes:0}, packageModels: [], slamConnected:false, visuals:[] };
  // A virtual arm with finite acceleration, quantized feedback and observation lag.
  // Only the mocked IPC adapter below can send to it. There is no robot endpoint.
  const axes={};
  const samples=[];
  const trace=[];
  for(const side of ["left","right"]) for(const joint of ["shoulder_pan","shoulder_lift","elbow_flex","wrist_flex","wrist_roll","gripper"]) {
    const name=side+"_"+joint;
    const position=joint==="gripper"?22:joint!=="shoulder_pan"?0:side==="left"?12.5:-3;
    axes[name+".pos"]={position,goal:position,speed:0,curve:profile[name]||[1,0]};
  }
  const sample=()=>Object.fromEntries(Object.entries(axes).map(([key,a])=>[key,Math.round(a.position*20)/20]));
  state.sim={on:false,feedback:sample(),trace,axes};
  setInterval(()=>{
    if(!state.sim.on)return;
    for(const a of Object.values(axes)){
      // Host watchdog replaces Goal_Position with Present_Position on expiry.
      if(a.deadline && performance.now()>=a.deadline && Math.abs(a.goal-a.position)>.35) {
        a.goal=a.position;a.deadline=0;state.sim.cutoffs=(state.sim.cutoffs??0)+1;
      }
      const diff=a.goal-a.position;
      const desired=Math.sign(diff)*Math.min(45,Math.sqrt(2*120*Math.abs(diff)));
      a.speed+=Math.max(-2.4,Math.min(2.4,desired-a.speed));
      if(Math.abs(diff)<=Math.abs(a.speed*.02)){a.position=a.goal;a.speed=0;}
      else a.position+=a.speed*.02;
      a.angle=a.position*a.curve[0]+a.curve[1];
    }
    if (!state.sim.freeze) state.sim.frame=(state.sim.frame||0)+1;
    samples.push(sample());
    if(samples.length>4) {
      const lagged=samples.shift();
      state.sim.feedback=state.sim.trackJog?sample():lagged;
    }
  },20);
  const connection = () => ({ connected: true, provider: 'codex', model: 'codex-test', connections: [{ provider: 'codex', model: 'codex-test', models: [{ id: 'codex-test', name: 'Test Codex' }] }], tools: [] });
  state.callbacks=[];
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener:()=>{}};
  window.__TAURI_INTERNALS__ = {
    transformCallback: callback => state.callbacks.push(callback), unregisterCallback: () => {},
    invoke: async (command, args = {}) => {
      state.calls.push({ command, args });
      if (command === 'desktop_list_serial_ports') return [
        {port:'COM4',suggestedArm:'right',isComplete:true,motorIds:[7,8,9,10,11,12]},
        {port:'COM3',suggestedArm:'left',isComplete:true,motorIds:[1,2,3,4,5,6]},
      ];
      if (command === 'desktop_get_teleop_calibration_status') return {leftCalibrated:true,rightCalibrated:true};
      if (command === 'agent_setup') {
        if(args.action==='probe')return args.provider==='codex'?'ready':state.installed===args.provider?(args.provider==='claude'?'api':'login'):'missing';
        if(args.action==='cancel' && state.stopInstall){state.stopInstall('cancelled');return 'cancelled';}
        if(args.action==='install' && state.holdInstall){
          args.onProgress.onmessage({stage:'download',received:2500000,total:10000000});
          return new Promise(resolve=>state.stopInstall=resolve);
        }
        if(args.action==='install'){state.installed=args.provider;return 'installed';}
        if(args.action==='login')throw 'Sign-in was not completed.';
        return 'cancelled';
      }
      if (command === 'whisper_package') {
        if(args.action==="install")state.whisper=true;
        if(args.action==="remove")state.whisper=false;
        if(args.action==="test")return "Hello world. This is a test of the robot microphone.";
        return {installed:!!state.whisper,supported:true,installing:false,bytes:0,total:1};
      }
      if(command==="studio_hardware")return {cpu:"Fixture CPU",gpus:["Fake GPU"],ram:16,free:8,memory:[]};
      if(command==="voice_input"){
        if(args.action==="motion_wait")return new Promise(resolve=>setTimeout(()=>resolve(!state.locked),args.body.ms));
        if(args.action==="wait")return new Promise(resolve=>setTimeout(()=>resolve(null),args.body.ms));
        if(args.action==="session")return {unlocked:!state.locked};
        if(args.action==="start")return new Promise((resolve,reject)=>{state.voiceResolve=resolve;state.voiceReject=reject;});
        if(args.action==="pulse")return {stage:"listening",finish:false,db:-20};
        if(args.action==="finish"||args.action==="cancel")state.voiceResolve?.({text:"Look at the door."});
        return {};
      }
      if (command === 'desktop_updates') {
        if (state.updateFailure === args.action) throw Error('Test update network/signature failure');
        if (args.action === 'check') return {status:'available',currentVersion:'0.1.4',version:'0.1.5',notes:'Improved robot controls'};
        if (args.action === 'download') return {status:'ready',version:'0.1.5'};
        throw Error('Release manual controls before installing a desktop update.');
      }
      if (command === 'workspace_info') return { origin: 'http://127.0.0.1:9999', endpoint: 'ws://127.0.0.1:9999/ws', socketEndpoint: 'ws://127.0.0.1:9999/ws?token=test' };
      if (command === 'workspace_request') {
        if (args.area === 'robots' && args.action === 'ssh') {
          if (args.body.op === 'save') state.savedSSH=true;
          if (args.body.op === 'forget') state.savedSSH=false;
          return {ok:true,data:{user:'sourccey',saved:!!state.savedSSH}};
        }
        if (args.area === "robots" && args.action === "audio") {
          if(!args.body.confirmed || args.body.robot!=="lan-test" || !args.body.epoch)throw Error("Unscoped audio");
          return {ok:true,data:args.body.name==="check_microphone_level"?{status:"completed",level_dbfs:-22}:{status:"completed"}};
        }
        if (args.area === 'camera') {
          const camera = state.camera ??= {connected:false,armed:false,running:false,frames:0};
          if(args.action==='connect') camera.connected=true;
          if(args.action==='arm') Object.assign(camera,{armed:true,running:!args.body.delegate});
          if(args.action==='frame') camera.frames++;
          if(args.action==='stop') Object.assign(camera,{armed:false,running:false});
          return {ok:true,data:{...camera}};
        }
        if (args.area === 'robots') {
          if (args.action === 'start') {
            await new Promise(resolve=>setTimeout(resolve,650));
            state.standby=false;
            return {ok:false,data:{error:"SSH timed out."}};
          }
          if (args.action !== 'tool') return { ok: true, data: { bridges: [] } };
          const { name, arguments: input } = args.body;
          if (name==="connect_robot") { state.stale=false; return {ok:true,data:{}}; }
          if (name==="drive_robot" && state.delayDrive) {
            state.delayDrive=false;
            await new Promise(resolve=>{state.failReleased=resolve;});
            return {ok:false,data:{error:"Outdated control request ignored."}};
          }
          if(state.sim.on && name==="step_robot_joint") {
            if(state.sim.reject && input.side==="right"){
              state.sim.rejections=(state.sim.rejections||0)+1;
              return {ok:false,data:{error:"Robot rejected command. Check Robot logs before starting a new control session."}};
            }
            const key=input.side+"_"+input.joint+".pos";
            const motor=axes[key], at=performance.now();
            const position=Math.round(motor.position*20)/20;
            if(state.sim.legacy && input.target!==undefined) throw Error("Unexpected absolute waypoint");
            const goal=input.target??(position+input.delta);
            trace.push({key,at,position,goal});
            if((input.jog_direction && Math.abs(goal-position)>20.001) || goal>100 || goal<(key.includes("gripper")?0:-100))
              throw Error("Unsafe step");
            if(state.sim.dropWrist && key==="left_wrist_flex.pos" && goal===state.sim.pose[key]){
              state.sim.dropWrist=false;
              return {ok:true,data:{target:goal}};
            }
            // A loaded wrist stops just shy of the saved encoder position.
            if(state.sim.wristLoad && key==="left_wrist_flex.pos" && goal===0) {
              motor.position=.93;motor.goal=.93;motor.speed=0;
              return {ok:true,data:{target:goal}};
            }
            if (input.jog_direction && state.sim.trackJog) {
              motor.position=goal;motor.speed=0;
            }
            if(!state.sim.blocked) {
              motor.goal=goal;
              motor.deadline=input.jog_direction?0:at+300;
            }
            return {ok:true,data:{target:goal}};
          }
          // Real position changes arrive after the IPC acknowledgement.
          if(name==="step_robot_joint" && state.follow && input.side==="left")
            setTimeout(()=>{state.pan=input.target??((state.pan??12.5)+input.delta);},120);
          if (name === 'get_robot_actions') return {ok:true,data:{actions:state.actions.slice().reverse()}};
          if (name === 'get_robot_events') return {ok:true,data:{events:state.events.slice().reverse()}};
          if (name==="get_robot_capabilities" && state.missingStatus) {
            return {ok:true,data:{robotId:"lan-test",connection:null,lerobotInstalled:state.installed,executionTransport:true,actions:[],events:[]}};
          }
          if (name==='get_robot_capabilities' && state.sim.glitch) {
            state.sim.glitch=false;
            throw Error("Read temporarily unavailable");
          }
          if (state.delayJointRead && (name==='get_robot_observations'||name==='get_robot_capabilities'))
            await new Promise(resolve=>setTimeout(resolve,900));
          if (name === 'get_robot_capabilities' || name === 'get_robot_observations') return { ok:true, data: { robotId:state.fleetTest?input.robot_id:'lan-test', lerobotInstalled:state.installed, executionTransport:true, activeOperation:state.active, actions:state.actions, events:state.events, connection: {
            ipAddress:input.robot_id==='lan-two'?'192.168.1.21':'192.168.1.20', jointStreaming:true, jointTargets:!state.sim.legacy,transportEpoch:state.transportEpoch,linkEpoch:state.epoch||'first', commandReady:!state.commandsDown, observationsFresh:!state.stale,
            status:state.stale||state.commandsDown?'stale':'connected', commandsEnabled:!state.commandsDown&&!state.stale&&!state.standby, hostControl:{log:state.log || [{at:1733200000000,event:"relay.connected"}],actions_enabled:!state.standby,owner:state.standby?null:"lan"}, commandPort:5555, observationPort:5556, protocolVersion:2, observationsReceived:state.sim.on?state.sim.frame:Math.floor(performance.now()/24), observationAgeSeconds:state.stale?4:0.03,
            observation:{state:state.voiceFixture??(state.sim.on?state.sim.feedback:{'left_shoulder_pan.pos':state.pan??12.5,'left_gripper.pos':22,'right_shoulder_pan.pos':-3,'z.pos':20,'x.vel':0,'y.vel':0,'theta.vel':0}),cameras:[{name:'front_left',imageAvailable:true,jpegBytes:200}],telemetry:{motors:{left_gripper:{age_s:.15,connected:true},right_gripper:{age_s:.3,connected:false}},capabilities:{base_ready:true,lift_ready:true,joint_units:"normalized",calibration_pose:state.sim.pose,arms:{left:{ready:true},right:{ready:true}}},battery:{state_of_charge:75,voltage:12.6},imu:{temperature_c:24},lidar:state.personFixture?{healthy:true,age_s:.02,scan:{timestamp_ns:Date.now()*1e6,
              points:Array.from({length:80},(_,i)=>[230+i,state.obstacle ? .6 : 3])}}:{healthy:true,scan:{points:[[90,2,100],[180,1,90],[270,0.35,90],[181,0.15,70],[342,0.32,70],[96.681,0.029,12],[97.367,0.028,14],[98.054,0.028,16],[98.74,0.028,17],[99.42,0.028,20],[100.135,0.028,21],[100.851,0.028,24],[101.566,0.028,26],[102.282,0.027,27],[102.997,0.027,29],[103.713,0.026,31],[104.428,0.026,31],[105.144,0.026,31],[105.859,0.026,31],[106.575,0.027,31],[107.29,0.027,31],[108,0.028,30],[108.713,0.028,29],[109.425,0.028,27],[110.138,0.029,26],[110.851,0.029,24],[111.564,0.029,22],[112.276,0.029,21],[112.989,0.029,18],[113.702,0.029,17],[114.415,0.029,16],[115.127,0.03,15],[115.84,0.03,13],[116.56,0.032,12],[117.275,0.033,11],[117.991,0.035,10],[189.032,0.248,34],[189.741,0.246,108],[190.45,0.243,166],[191.2,0.24,169],[191.903,0.239,168],[192.605,0.239,166],[193.308,0.239,161],[194.011,0.241,145],[194.714,0.244,96],[195.416,0.247,86],[196.119,0.25,133],[196.822,0.262,139],[337.571,0.226,67],[338.28,0.225,107],[338.99,0.224,97],[339.706,0.221,82],[340.423,0.217,77],[341.139,0.215,70],[341.855,0.214,68],[342.572,0.216,56],[343.288,0.218,46],[344.005,0.221,49],[344.721,0.224,48],[345.437,0.228,52],[346.154,0.231,60]]}}},packetBytes:2048}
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
          if (name === 'get_robot_camera' && state.staleCamera===input.camera)
            return {ok:true,data:{jpegBase64:frame,observedAt:Date.now()/1000-80,camera:input.camera}};
          if (name === 'get_robot_camera') return {ok:true,data:{jpegBase64:state.personFixture?btoa(atob(frame)+(state.frozen?"still":String(Date.now()))):frame,observedAt:Date.now()/1000,camera:input.camera}};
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
        if (args.action === 'localmodels') return args.body.port === 8080
          ? {ok:true,data:{models:['Inkling 2 Mini','Test model']}}
          : {ok:false,data:{error:'Start the selected server on this computer, then refresh.'}};
        if (args.action === 'models') return {ok:true,data:{models:[{id:'codex-test',name:'Test Codex'}]}};
        if (args.action === 'connect') { state.connected = true; return { ok: true, data: connection() }; }
        if (args.action === 'disconnect') { state.connected = false; return { ok: true, data: { connected: false } }; }
        if(args.action==="chat" && args.body.messages.at(-1).content.startsWith("Read the battery")){
          return {ok:true,data:{message:'<studio_call>{"name":"check_microphone_level","arguments":{}}</studio_call>',tools:[]}};
        }
        if (args.action==="chat" && args.body.messages.at(-1).content.startsWith("Greet the group")){
          return {ok:true,data:{message:'<studio_call>{"name":"speak_text","arguments":{"text":"Welcome everyone!"}}</studio_call>',tools:[]}};
        }
        if (args.action==="chat" && args.body.studioContext?.image) {
          const {robotId,state:snapshot,image}=args.body.studioContext;
          if(args.body.studioContext.voiceImageOnly){
            if(!args.body.toolsEnabled || robotId!=="lan-test" || !image.jpegBase64.startsWith("/9j/") ||
                args.body.studioContext.devices || Object.keys(snapshot).length || !args.body.messages.at(-1).content.startsWith("Voice conversation."))
              throw Error("Bad snapshot scope");
            return {ok:true,data:{message:"I see the "+image.camera.replaceAll("_"," ")+" fixture.",tools:[{name:"get_robot_camera",result:{status:"returned"}}]}};
          }
          const devices=args.body.studioContext.devices;
          if(Object.keys(devices).length!==22 || devices.left_gripper.connected!==true ||
            devices.right_gripper.connected!==false || devices.imu.temperatureC!==24 || devices.battery.percent!==75 ||
            devices.front_left.imageAvailable!==true || !devices.speaker.actions.includes("speak_text") ||
            "follow" in snapshot || "arms" in snapshot || "calibrationPose" in snapshot)
              throw Error("Device inventory missing or UI inspection leaked");
          if(robotId!=="lan-test" || !snapshot.hardware || !image.jpegBase64.startsWith("/9j/") || image.jpegBase64.length>160000)
            throw Error("Invalid vision context");
          return {ok:true,data:{message:"Vision fixture "+image.camera+" missing "+image.missing.join(","),tools:[]}};
        }
        if (args.action==="chat" && args.body.messages.at(-1).content.startsWith("Move forward for ")) {
          if(args.body.provider!=="codex" || !args.body.toolsEnabled || args.body.studioRobot!=="lan-test")throw Error("Wrong tool scope");
          const duration=args.body.messages.at(-1).content.startsWith("Move forward for 2 seconds")?2000:1000;
          const call={name:"drive_robot",arguments:{direction:"forward",duration_ms:duration,speed:.9}};
          return {ok:true,data:{message:"<studio_call>"+JSON.stringify(call)+"</studio_call>",
            usage:{input:123,output:45},summaries:["Checking the requested duration."],
            tools:[{name:"Codex · exec",result:{status:"reported"}},{name:call.name,result:{studioRequest:call,status:"proposed",executed:false,token:"never-index"}}]}};
        }
        if (args.action==='chat' && args.body.messages.at(-1).content.startsWith("Request paired reset")) {
          if(!args.body.toolsEnabled || args.body.studioRobot!=="lan-test" || !args.body.messages.at(-1).content.includes("studio_controls"))throw Error("Missing automatic tools");
          return {ok:true,data:{message:'<studio_call>{"name":"studio_controls","arguments":{"action":"reset_arms","step":10}}</studio_call>',tools:[]}};
        }
        if(args.action==="chat" && args.body.messages.at(-1).content.startsWith("Read the shoulder fixture"))
          return {ok:true,data:{message:'<studio_call>{"name":"get_robot_device","arguments":{"device_id":"right_shoulder_lift"}}</studio_call>',tools:[]}};
        if (args.action === 'chat' && args.body.messages.at(-1).content.includes("[Studio UI]")) {
          return {ok:true,data:{message:'<studio>{"title":"Power","widgets":[{"type":"battery"},{"type":"left_arm"}]}</studio>',tools:[]}};
        }
        if(args.action==="chat"&&args.body.messages.at(-1).content.startsWith("Classify a spoken robot base request.")){
          if(args.body.toolsEnabled || args.body.studioContext || args.body.studioRobot || args.body.messages.length!==1)throw Error("Unexpected classifier context");
          const text=JSON.parse(args.body.messages[0].content.split("\nTranscript: ")[1]);
          const message=text.includes("room")?"backward":text.includes("left")?"right":"none";
          if(text.includes("extra"))await new Promise(resolve=>setTimeout(resolve,1200));
          return {ok:true,data:{message,tools:[]}};
        }
        if(args.action==="chat"&&args.body.messages.at(-1).content.startsWith("Voice conversation.")){
          if(args.body.toolsEnabled||args.body.studioContext||args.body.studioRobot)throw Error("Unexpected ambient tools");
          const prompt=args.body.messages.at(-1).content;
          const data=JSON.parse(prompt.split("Current telemetry: ")[1].split("\nUser said: ")[0]);
          if(!data.fresh||Object.keys(data.devices).length!==22||data.devices.imu.temperatureC!==24||
              /robot_id|192\.168|actions"|logs|jpeg|calibration|relay\.connected/.test(JSON.stringify(data)))
            throw Error("Unexpected voice telemetry scope");
          if(prompt.endsWith("Compare the two shoulder pan and motor readings.")){
            if(data.devices.left_shoulder_pan.position!==14.25 || data.devices.right_shoulder_pan.position!==-3 ||
                data.devices.left_shoulder_lift.position!==-45 || data.devices.right_shoulder_lift.position!==52)
              throw Error("Missing current shoulder readings");
            return {ok:true,data:{message:"Left pan 14.25, lift -45. Right pan -3, lift 52.",tools:[]}};
          }
          if(args.body.messages.at(-1).content.endsWith("Whose turn is it?")){
            if(!args.body.messages.some(m=>m.content==="Can you turn the tools on for me?"))throw Error("Missing previous turn");
            return {ok:true,data:{message:"Your turn.",tools:[]}};
          }
          return {ok:true,data:{message:"Here is a short joke.",tools:[]}};
        }
        if (args.action === 'chat') return { ok: true, data: { message: 'Hello from the test model.', tools: state.chatVisual ? [{name:'preview_harness_route',result:state.chatVisual}] : [] } };
        return { ok: true, data: state.connected ? connection() : { connected: false, connections: [] } };
      }
      if(command==="studio_slam"){
        if(args.action==="import")state.slamInstalled=true;
        if(args.action==="remove")state.slamInstalled=false;
        if(args.action==="start"){state.slamOwned=true;return {instance:"first-service"};}
        if(args.action==="stop")state.slamOwned=false;
        if(args.action==="scan")return {accepted:true,tracking:"tracking"};
        return {};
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
        { id: 'slam', name: 'Sourccey SLAM', description: 'Mapping, localization, and spatial memory.', platforms: ['linux', 'macos', 'windows'], driver: null, integration:'local-service',managed:{version:'0.1.0',bytes:1800000,supported:true,installed:!!state.slamInstalled,running:!!state.slamOwned},status:state.slamConnected||state.slamOwned?'connected':'available',connection:{port:7410,connected:state.slamConnected,summary:{tracking:'waiting'}} },
      ] };
      if (command === 'install_package') {
        state.installAttempts++;
        if (state.installAttempts === 1) throw new Error('Test installer is offline. Retry.');
        state.installed = true;
        return;
      }
      if (command === 'desktop_setup_progress') return { running: false, status: state.installed ? 'success' : null, percent: state.installed ? 100 : 0, log: [] };
      if(command==='plugin:event|listen' && args.event==='studio-controls') {
        state.command=(argsIn,ttl=350)=>{
          const reply="studio-reply-"+crypto.randomUUID();
          state.callbacks[args.handler-1]({payload:{args:argsIn,reply,expires:Date.now()+ttl}});
          return state.calls.findLast(call=>call.command==="plugin:event|emit" && call.args.event===reply)?.args.payload;
        };
      }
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
      if (data.type === 'discover') state.dropDiscovery=()=>{ this.close(); this.onclose?.(); };
      if (data.type === 'discover') setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'discovered', robots: state.fleetTest?[robot,{...robot,id:'lan-two',ipAddress:'192.168.1.21'}]:state.hasRobot?[robot]:[] }) }), 0);
      if (data.type === 'connect' && state.rejectOnce) {
        state.rejectOnce = false;
        setTimeout(() => this.onmessage?.({data:JSON.stringify({type:'error',message:'Expired discovery result.'})}),0);
        return;
      }
      if (data.type === 'connect') { setTimeout(() => this.onmessage?.({ data:JSON.stringify({type:'connected',robotId:data.robotId}) }),0); this.timer=setInterval(()=>this.onmessage?.({data:JSON.stringify({type:'telemetry',robot})}),1000); }
      if (data.type === 'disconnect') setTimeout(()=>this.onmessage?.({data:JSON.stringify({type:'disconnected',robotId:'lan-test'})}),0);
    }
    close() { this.readyState = 3; clearInterval(this.timer); }
  }
  window.WebSocket = MockSocket;
}, {profile,frame:(await readFile(new URL("./fixtures/camera.jpg",import.meta.url))).toString("base64")});
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.getByRole('button', { name: 'Discover robots', exact: true }).waitFor();
  assert.match(await page.getByRole('button',{name:'Discover robots',exact:true}).evaluate(el=>getComputedStyle(el).backgroundImage),/linear-gradient/);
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
  assert.deepEqual(await page.evaluate(()=>window.__workspaceTest.calls.find(c=>c.command==='workspace_request'&&c.args.area==='ai'&&c.args.action==='discover')?.args.body),{});
  await page.locator('.connected-row').waitFor();
  const robotMenu=page.locator("#workspace-navigation").getByRole("button",{name:"Robots",exact:true});
  await robotMenu.click();
  assert.equal(await robotMenu.getAttribute("aria-expanded"),"false");
  assert.equal(await page.locator(".connected-row").isVisible(),false);
  await robotMenu.press("Space");
  await page.locator(".connected-row").waitFor();
  await page.screenshot({path:join(tmpdir(),'desktop-chat.png')});
  await page.getByRole('button',{name:'Show robot details',exact:true}).click();
  const robot=page.getByRole('dialog',{name:'Sourccey',exact:true});
  const view = async name=>robot.getByRole('navigation',{name:'Robot views'}).getByRole('button',{name,exact:true}).click();
  const setting = async name=>{await view("Settings");await robot.locator(".station-settings").getByRole("button",{name}).click();};
  await robot.getByRole("button",{name:"Disable controls",exact:true}).waitFor();
  await robot.getByAltText('Front left robot camera').waitFor();
  await view("Settings");
  await robot.locator(".studio-ssh summary").click();
  assert.equal(await robot.getByLabel("Username").inputValue(),"sourccey");
  await robot.getByLabel("Password",{exact:true}).fill("fixture-only");
  await robot.getByRole("button",{name:"Test & save"}).click();
  await robot.getByRole("button",{name:"Verified"}).waitFor();
  assert.equal(await robot.getByLabel("Password",{exact:true}).inputValue(),"");
  await robot.getByRole("button",{name:"Forget",exact:true}).click();
  await robot.getByRole("button",{name:"Test & save"}).waitFor();
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.some(c=>c.args?.action==="start")),false);
  await view("Controls");
  const surface = selector => page.locator(selector).evaluate(el=>getComputedStyle(el).backgroundColor);
  assert.equal(await surface(".chat-main"),await surface(".station-panel"));
  const power=robot.locator("footer.studio-power");
  assert.equal(await robot.locator(".robot-stop").count(),1);
  await power.getByRole("button",{name:"Stop robot"}).waitFor();
  await page.evaluate(()=>{window.__workspaceTest.standby=true;});
  await page.getByText("Robot stopped",{exact:true}).waitFor();
  await power.getByRole("button",{name:"Start robot"}).click();
  await power.getByText("Sending start request",{exact:true}).waitFor({timeout:3000});
  assert.equal(await power.getByRole("button",{name:"Start robot"}).getAttribute("aria-busy"),"true");
  assert.equal(await power.getByRole("button",{name:"Stop robot"}).isEnabled(),true);
  await power.getByText("Started",{exact:true}).waitFor();
  await page.getByText("Robot started",{exact:true}).waitFor();
  const manualCalls=()=>page.evaluate(()=>window.__workspaceTest.calls.map(c=>c.args?.body)
    .filter(c=>["drive_robot","release_robot"].includes(c?.name))
    .map(c=>c.name==="release_robot"?"release":c.arguments.direction));
  await robot.getByRole("button",{name:"Disable controls",exact:true}).waitFor();
  await page.keyboard.press("w");
  assert.deepEqual((await manualCalls()).slice(-2),["forward","release"],"W works immediately after Start");
  const logTools=robot.locator(".robot-panel-body .connection-tools");
  const movementPanel=robot.locator(".robot-drive-layout");
  const jointPanel=robot.locator(".robot-servo-controls");
  const audioPanel=robot.getByRole("region",{name:"Robot audio and events"});
  const boundsOf=element=>element.evaluate(el=>el.getBoundingClientRect().toJSON());
  assert((await boundsOf(movementPanel)).bottom <= (await boundsOf(jointPanel)).top);
  assert((await boundsOf(jointPanel)).bottom <= (await boundsOf(audioPanel)).top);
  assert.equal(await power.locator("button").count(),2);
  const footerTop=(await boundsOf(power)).top;
  const scrollBody=robot.locator(".robot-panel-body");
  await scrollBody.evaluate(el=>{el.scrollTop=0});
  const movementTop=(await boundsOf(movementPanel)).top;
  await scrollBody.evaluate(el=>{el.scrollTop=el.scrollHeight});
  assert((await boundsOf(movementPanel)).top < movementTop);
  assert.equal((await boundsOf(power)).top,footerTop);
  console.log("PASS movement scrolls above joints and audio, Start and Stop stay fixed");
  const logsButton = logTools.getByRole("button",{name:"Robot logs"});
  await logsButton.click();
  await logTools.getByRole("region",{name:"Recent robot activity"}).getByText(/Relay connected/).waitFor();
  await logTools.getByRole("button",{name:"Clear logs"}).click();
  await logTools.getByText("No events yet").waitFor();
  await logsButton.click();
  await logsButton.click();
  await logTools.getByText("No events yet").waitFor();
  await page.evaluate(()=>{window.__workspaceTest.log=[{at:1733200000000,event:"relay.connected"},{at:1733200001000,event:"relay.idle"}]});
  await logTools.getByText(/Relay ready/).waitFor({timeout:3000});
  assert.equal(await logTools.getByText(/Relay connected/).count(),0);
  await logsButton.click();
  await scrollBody.evaluate(el=>{el.scrollTop=0});
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.action==="start").length),1);
  assert.equal(await robot.getByText(/SSH timed out|Confirm start|Waiting for live status/).count(),0);
  console.log("PASS single footer start, telemetry overrides late SSH failure, no repeat");
  await view('Status');
  assert.equal(await robot.locator('.station-health dd').count(),22);
  await page.getByLabel('Message your robot').waitFor();
  await page.waitForTimeout(360);
  await robot.locator('.station-health section[aria-label="Left arm"] dd[data-state=up]').waitFor();
  await robot.locator('.station-health section[aria-label="Right arm"] dd[data-state=down]').waitFor();
  await page.screenshot({path:join(tmpdir(),'desktop-status-panel.png')});
  assert.equal(await robot.getByRole('button',{name:'Cameras & LiDAR'}).count(),0);
  await view("Controls");
  await robot.getByLabel('LiDAR observation').waitFor();
  await robot.getByAltText('Front left robot camera').waitFor();
  await setting("QA");
  await robot.getByRole('heading',{name:'Hardware checks'}).waitFor();
  await setting("Calibration");
  await robot.getByRole('heading',{name:'Calibration readiness'}).waitFor();
  await view("Controls");
  await robot.getByRole('button',{name:'Move forward',exact:true}).waitFor();
  const forwardButton=robot.getByRole("button",{name:"Move forward",exact:true});
  assert.equal(await robot.getByRole("button",{name:"Medium",exact:true}).getAttribute("aria-pressed"),"true");
  await robot.getByText("Manual controls",{exact:true}).click();
  assert(await forwardButton.isEnabled());
  await robot.getByRole("button",{name:"Disable controls"}).click();
  assert(await forwardButton.isDisabled());
  await robot.getByText("Select Enable to drive",{exact:true}).waitFor();
  const beforeDisabled=(await manualCalls()).length;
  await page.keyboard.press("w");
  assert.equal((await manualCalls()).length,beforeDisabled);
  await robot.getByRole("button",{name:"Enable controls"}).click();
  await robot.getByText("Manual controls",{exact:true}).click();
  assert(await forwardButton.isEnabled());
  for (const [key,direction] of [["w","forward"],["a","left"],["s","backward"],["d","right"],["ArrowUp","forward"],["ArrowDown","backward"],["z","turn_left"],["x","turn_right"],["q","up"],["e","down"]]) {
    const n=(await manualCalls()).length;
    await page.keyboard.press(key);
    assert.deepEqual((await manualCalls()).slice(n),[direction,"release"],key);
  }
  await page.keyboard.down("w");
  await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(310);
  assert.equal((await manualCalls()).at(-1),"release");
  assert(await forwardButton.isEnabled());
  await page.keyboard.up("w");
  await page.keyboard.down("w");
  await page.keyboard.down("d");
  await page.keyboard.up("w");
  assert.equal((await manualCalls()).at(-1),"right","old key-up cannot interrupt a newer hold");
  const composer=page.getByLabel("Message your robot",{exact:true});
  await composer.focus();
  assert.equal((await manualCalls()).at(-1),"release");
  await page.keyboard.up("d");
  const beforeChat=(await manualCalls()).length;
  await page.keyboard.type("wasd");
  assert.equal((await manualCalls()).length,beforeChat);
  await composer.fill("");
  assert(await forwardButton.isEnabled(),"chat focus releases motion without turning controls off");
  await forwardButton.click();
  await page.evaluate(()=>{window.__workspaceTest.delayDrive=true;});
  const beforeStall = (await manualCalls()).length;
  await page.keyboard.down("w");
  await page.waitForFunction(()=>window.__workspaceTest.failReleased);
  await page.waitForTimeout(550);
  await page.evaluate(()=>{window.__workspaceTest.failReleased();window.__workspaceTest.failReleased=null;});
  await page.waitForTimeout(320);
  assert.deepEqual((await manualCalls()).slice(beforeStall),["forward","release"]);
  await page.keyboard.up("w");
  assert(await forwardButton.isEnabled());
  await page.evaluate(()=>{window.__workspaceTest.delayDrive=true;});
  await page.keyboard.press("w");
  await page.waitForFunction(()=>window.__workspaceTest.failReleased);
  await page.keyboard.down("s");
  await page.evaluate(()=>window.__workspaceTest.failReleased());
  await page.waitForTimeout(320);
  assert.equal((await manualCalls()).at(-1),"backward");
  await page.keyboard.up("s");
  assert(await forwardButton.isEnabled(),"a released command cannot disable current controls");
  console.log("PASS keyboard after Start, shortcuts, overlapping holds, chat focus and delayed errors");
  await forwardButton.click();
  await page.keyboard.down("w");
  const changeStart=(await manualCalls()).length;
  await robot.getByRole("button",{name:"Fast",exact:true}).click();
  await page.waitForFunction(()=>window.__workspaceTest.calls.some(c=>c.args?.body?.name==="drive_robot" && c.args.body.arguments.speed===1 && c.args.body.arguments.direction==="forward"));
  assert(!(await manualCalls()).slice(changeStart).includes("release"));
  await page.keyboard.up("w");
  assert(await forwardButton.isEnabled());
  assert.equal((await manualCalls()).at(-1),"release");
  await page.waitForFunction(()=>window.__workspaceTest.calls.some(c=>c.args?.body?.name==='drive_robot' && c.args.body.arguments.speed===0.9));
  for(const [name,speed] of [["Slow",0.8],["Medium",0.9],["Fast",1]]) {
    await robot.getByRole('button',{name,exact:true}).click();
    await robot.getByRole('button',{name:'Move forward',exact:true}).click();
    await page.waitForFunction(speed=>window.__workspaceTest.calls.some(c=>c.args?.body?.name==='drive_robot' && c.args.body.arguments.speed===speed),speed);
  }
  await page.waitForFunction(()=>!document.querySelector('[aria-label="Move forward"]').disabled);
  await page.screenshot({path:join(tmpdir(),'studio5-controls.png')});
  await robot.locator(".drive-hint").scrollIntoViewIfNeeded();
  const hint=await robot.locator(".drive-hint").boundingBox();
  assert(hint.y+hint.height <= (await power.boundingBox()).y,"Footer must leave the shortcuts visible");
  await robot.getByRole('button',{name:'Pause',exact:true}).waitFor();
  await robot.getByAltText('Front left robot camera').waitFor();
  await robot.getByRole('button',{name:'Move forward',exact:true}).click();
  await page.waitForFunction(()=>window.__workspaceTest.calls.some(c=>c.args?.body?.name==='drive_robot'));
  assert.equal(await page.evaluate(()=>window.__workspaceTest.installed),false);
  assert.equal(await robot.getByRole('tab',{name:'LeRobot',exact:true}).count(),0);
  assert.equal(await robot.locator('.station-nav button').count(),3);
  await robot.getByRole('button',{name:'Lift up',exact:true}).click();
  await robot.getByText('LiDAR · 35 cm',{exact:true}).waitFor();
  await robot.getByRole('button',{name:'Expand LiDAR'}).click();
  await page.getByRole('dialog',{name:'LiDAR detail'}).getByRole('button',{name:'1 m',exact:true}).click();
  const scan=page.getByRole('dialog',{name:'LiDAR detail'});
  const orange=scan.locator('circle[fill="#ffac65"]');
  assert.equal(await orange.count(),3,"preserve real obstacles in front and on both sides");
  await scan.getByRole('button',{name:'Raw scan'}).click();
  assert.equal(await orange.count(),59);
  await scan.getByRole('button',{name:'Raw scan'}).click();
  await page.getByRole('button',{name:'Close LiDAR'}).click();
  await robot.getByLabel('LiDAR observation').getByRole('img',{name:/1 metre radius/}).waitFor();
  await robot.locator('.robot-servo-controls > summary').click();
  assert.equal(await robot.getByLabel('Joint step',{exact:true}).inputValue(),"100");
  assert.deepEqual(await robot.locator(".joint-step button").allTextContents(),["1","10","50","100"]);
  await robot.getByLabel('Joint step',{exact:true}).fill('101');
  assert(await robot.getByLabel('Increase left shoulder_pan').isDisabled());
  await robot.getByRole('button',{name:'10',exact:true}).click();
  for (const side of ['left','right']) {
    if (side==='right') await page.waitForTimeout(200);
    if (side==='right') await robot.getByLabel('Joint step',{exact:true}).fill('0.25');
    await robot.getByRole('button',{name:'Increase '+side+' shoulder_pan',exact:true}).click();
    await page.waitForFunction(side=>window.__workspaceTest.calls.some(c=>c.args?.body?.name==='step_robot_joint' && c.args.body.arguments.side===side && c.args.body.arguments.target===(side==="left"?22.5:-2.75)),side);
    await robot.getByText(new RegExp(side+" shoulder pan · No movement confirmed")).first().waitFor();
    assert.equal(await robot.getByLabel(side+" target position").inputValue(),side==="left"?"22.5":"-2.75");
  }
  await robot.getByText(/right shoulder pan · No movement confirmed/).waitFor();
  await page.evaluate(()=>{window.__workspaceTest.follow=true;});
  const goal=robot.getByLabel("left target position");
  const go=robot.getByLabel("Go to left shoulder_pan");
  await goal.fill("101");
  assert(await go.isDisabled());
  await goal.fill("60");
  await robot.locator(".arm-pair").evaluate(e=>e.scrollIntoView({block:"center"}));
  await robot.locator(".arm-pair").screenshot({path:join(tmpdir(),"studio-arm-targets.png")});
  await goal.fill("16.5");
  await go.click();
  await page.waitForFunction(()=>Math.abs(window.__workspaceTest.pan-16.5)<.01);
  await go.waitFor();
  await robot.getByLabel("Joint step",{exact:true}).fill("10");
  const jog=robot.getByLabel("Increase left shoulder_pan");
  await jog.hover();
  await page.mouse.down();
  await page.waitForFunction(()=>window.__workspaceTest.pan>18);
  await page.mouse.up();
  await page.waitForTimeout(160);
  const stoppedAt=await page.evaluate(()=>window.__workspaceTest.pan);
  await page.waitForTimeout(450);
  assert.equal(await page.evaluate(()=>window.__workspaceTest.pan),stoppedAt);
  const minus=robot.getByLabel("Decrease left shoulder_pan");
  await minus.hover();
  await page.mouse.down();
  await page.waitForFunction(n=>window.__workspaceTest.pan<n-1,stoppedAt)
    .catch(async error=>{
      console.error("Reverse jog",await page.evaluate(()=>[window.__workspaceTest.pan,
        document.querySelector(".joint-feedback")?.textContent,
        window.__workspaceTest.calls.filter(c=>c.args?.body?.name==="step_robot_joint").slice(-5).map(c=>c.args.body.arguments)]));
      throw error;
    });
  await page.evaluate(()=>{window.__workspaceTest.stale=true;});
  await page.waitForFunction(()=>document.querySelector('[aria-label="Decrease left shoulder_pan"]').disabled);
  const stepCount=()=>page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name==="step_robot_joint").length);
  const atLoss=await stepCount();
  const savedGoal=await goal.inputValue();
  await page.evaluate(()=>Object.assign(window.__workspaceTest,{epoch:"after-arm-gap",stale:false}));
  await page.waitForFunction(()=>!document.querySelector('[aria-label="Decrease left shoulder_pan"]').disabled);
  await page.mouse.up();
  await page.waitForTimeout(450);
  assert.equal(await stepCount(),atLoss,"a lost hold cannot restart or send a click after recovery");
  assert.equal(await goal.inputValue(),savedGoal);
  assert(await goal.isVisible());
  await minus.focus();
  await page.keyboard.down("Space");
  await page.waitForFunction(n=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name==="step_robot_joint").length>=n+2,atLoss);
  await page.keyboard.up("Space");
  const released=await stepCount();
  await page.waitForTimeout(500);
  assert.equal(await stepCount(),released,"keyboard release ends repeating joint commands");
  await page.evaluate(()=>{window.__workspaceTest.follow=false;window.__workspaceTest.pan=12.5;});
  await page.evaluate(()=>{window.__workspaceTest.sim.on=true;});
  await page.waitForTimeout(1100);
  const simTrace=()=>page.evaluate(()=>window.__workspaceTest.sim.trace);
  const reach=async goalValue=>{
    await page.waitForFunction(v=>Math.abs(window.__workspaceTest.sim.feedback["left_shoulder_pan.pos"]-v)<=.06,goalValue);
    await go.waitFor();
  };
  await robot.getByLabel("Joint step",{exact:true}).fill("1");
  await goal.fill("15");
  const plusTarget=robot.getByRole("button",{name:"Increase left target",exact:true});
  const minusTarget=robot.getByRole("button",{name:"Decrease left target",exact:true});
  await plusTarget.hover();await page.mouse.down();await page.waitForTimeout(630);await page.mouse.up();
  const edited=Number(await goal.inputValue());
  assert(edited>=18);
  await minusTarget.focus();await page.keyboard.down("Space");await page.waitForTimeout(545);await page.keyboard.up("Space");
  assert(Number(await goal.inputValue())<=edited-2);
  assert.equal((await simTrace()).length,0,"editing a target must never start a motor");
  for (const destination of [-25,100,-100,14.5]) {
    const start=(await simTrace()).length;
    await goal.fill(String(destination));
    if (destination>0) await goal.press("Enter"); else await go.click();
    await reach(destination);
    const sent=(await simTrace()).slice(start);
    assert(sent.length>1 && sent.every(p=>p.goal===destination),"renew only the original endpoint");
    assert.equal(await page.evaluate(()=>window.__workspaceTest.sim.cutoffs??0),0);
  }
  // Separate commanded velocity from mechanical top speed: immediate
  // simulated servo, asynchronous encoder and native IPC polling.
  await page.evaluate(()=>{window.__workspaceTest.sim.trackJog=true;});
  for(const speed of [1,10,50,100]){
    await page.evaluate(()=>{
      const sim=window.__workspaceTest.sim;
      Object.assign(sim.axes["left_shoulder_pan.pos"],{position:70,goal:70,speed:0});
      sim.feedback["left_shoulder_pan.pos"]=70;
    });
    await robot.getByRole("button",{name:String(speed),exact:true}).click();
    const beforeHold=(await simTrace()).length;
    await minus.hover();await page.mouse.down();
    await page.waitForFunction(n=>{
      const t=window.__workspaceTest.sim.trace;
      return t.length>n && t.at(-1).at-t[n].at>=760;
    },beforeHold);
    await page.mouse.up();
    const held=(await simTrace()).slice(beforeHold);
    const rate=(held[0].goal-held.at(-1).goal)*1000/(held.at(-1).at-held[0].at);
    console.log("Jog preset",speed,"commanded units/s",rate.toFixed(2));
    assert(Math.abs(rate-speed)<speed*.08,"each preset must produce the selected commanded velocity");
    assert(held.every((p,i)=>p.goal<p.position+.05 && p.position-p.goal<=20.001 &&
      (!i || (p.goal<held[i-1].goal && held[i-1].goal-p.goal<=7.501))));
    await page.waitForTimeout(400);
    assert.equal((await simTrace()).length,held.length+beforeHold,"release must stop jogging");
  }
  await page.evaluate(()=>{window.__workspaceTest.sim.trackJog=false;});
  // A loaded shoulder can only follow at 45 units/s with 80 ms encoder lag.
  const liftUp=robot.getByLabel("Increase left shoulder_lift");
  const liftDown=robot.getByLabel("Decrease left shoulder_lift");
  const liftIndex=(await simTrace()).length;
  await liftUp.hover();await page.mouse.down();
  await page.waitForFunction(n=>window.__workspaceTest.sim.trace.length>=n+10,liftIndex);
  assert.equal(await robot.locator(".arm-pair [data-jogging]:disabled").count(),0);
  assert.equal(await robot.locator(".arm-pair .arm-adjust:disabled").count(),0);
  assert(await goal.isEnabled() && await liftDown.isEnabled());
  await page.mouse.up();
  const liftTrace=(await simTrace()).slice(liftIndex);
  assert(liftTrace.every((p,i)=>p.key==="left_shoulder_lift.pos" && p.goal-p.position<=16.01 &&
    (!i || (p.goal>liftTrace[i-1].goal && p.goal-liftTrace[i-1].goal<=7.501))));
  assert(liftTrace[0].goal<=1.1 && liftTrace[1].goal<6,"lift starts smoothly");
  await page.waitForTimeout(400);
  assert.equal((await simTrace()).length,liftIndex+liftTrace.length,"no delayed 100-unit click on release");
  await liftDown.focus();await page.keyboard.down("Space");
  await page.waitForFunction(n=>window.__workspaceTest.sim.trace.length>=n+3,liftIndex+liftTrace.length);
  await liftUp.focus();await page.keyboard.down("Enter");
  await page.keyboard.up("Space");
  await page.waitForFunction(()=>document.querySelector('[aria-label="Increase left shoulder_lift"]')?.dataset.jogging==="true");
  await page.keyboard.up("Enter");
  const lifted=(await simTrace()).length;
  await page.waitForTimeout(400);
  assert.equal((await simTrace()).length,lifted);
  await robot.getByLabel("left target joint").selectOption("shoulder_pan");
  console.log("PASS loaded shoulder lift, live controls while jogging and release");
  const rightGoal=robot.getByLabel("right target position");
  await rightGoal.fill("0"); await rightGoal.press("Enter");
  await page.waitForFunction(()=>Math.abs(window.__workspaceTest.sim.feedback["right_shoulder_pan.pos"])<=.051);
  await robot.getByLabel("Go to right shoulder_pan").waitFor();
  // Never silently downgrade a target to deltas on an older bridge.
  await page.evaluate(()=>{window.__workspaceTest.sim.legacy=true;});
  await page.waitForTimeout(1300);
  const oldCount=(await simTrace()).length;
  await goal.fill("17.5");await go.click();
  await robot.getByText("Restart Desktop to enable joint targets").waitFor();
  assert.equal((await simTrace()).length,oldCount);
  await page.evaluate(()=>{window.__workspaceTest.sim.legacy=false;});
  await page.waitForTimeout(1300);
  const beforeStop=(await simTrace()).length;
  await goal.fill("75");await go.click();
  await page.waitForFunction(n=>window.__workspaceTest.sim.trace.length>=n+2,beforeStop);
  await page.keyboard.press("Escape");
  const afterStop=(await simTrace()).length;
  await page.waitForTimeout(650);
  assert.equal((await simTrace()).length,afterStop,"Escape cancels absolute target renewal");
  await page.evaluate(()=>{window.__workspaceTest.delayJointRead=true;});
  await goal.fill("65");await goal.press("Enter");
  await robot.getByText("Position unavailable · Try again").waitFor({timeout:2000});
  await page.evaluate(()=>{window.__workspaceTest.delayJointRead=false;});
  await page.waitForTimeout(550);
  assert.equal((await simTrace()).length,afterStop,"a late initial read cannot resurrect a target");
  assert(await goal.isEnabled(),"a delayed read must release the target editor");
  const beforeStallCount=(await simTrace()).length;
  await page.evaluate(()=>{window.__workspaceTest.sim.blocked=true;});
  await goal.fill("80");
  await go.click();
  await robot.getByText(/left shoulder pan · No movement confirmed/).first().waitFor();
  await page.waitForTimeout(350);
  const stalled=(await simTrace()).slice(beforeStallCount);
  assert(stalled.length>1 && stalled.length<=8 && stalled.every(p=>p.goal===80),
    "stalled motion must send only the requested endpoint, for a bounded window");
  await page.waitForTimeout(400);
  assert.equal((await simTrace()).length,beforeStallCount+stalled.length);
  const angles=await page.evaluate(()=>Object.values(window.__workspaceTest.sim.axes).map(a=>a.angle));
  assert.equal(angles.length,12);
  assert(angles.every(Number.isFinite));
  console.log("PASS virtual 12-joint arm, target adjustment, Go, Enter, full travel with watchdog, 100-unit step, legacy protection and stall cutoff");
  {
    const reset=robot.getByRole("button",{name:"Reset arms to calibration pose"});
    assert(await reset.isDisabled(),"the robot must supply its own pose");
    await page.evaluate(()=>{
      const sim=window.__workspaceTest.sim;
      sim.blocked=false; sim.trackJog=true; sim.pose={};
      for(const [key,motor] of Object.entries(sim.axes)){
        const left=key.startsWith("left");
        const target=key.includes("shoulder_lift")?-100:key.includes("gripper")?(left?98:2):0;
        sim.pose[key]=target;
        const position=target+(target>50?-6:6);
        Object.assign(motor,{position,goal:position,speed:0});
      }
    });
    await robot.getByLabel("Joint step",{exact:true}).fill("100");
    const beforeReset=(await simTrace()).length;
    const stopReset=robot.getByRole("button",{name:"Stop reset",exact:true});
    const command=(args,ttl=350)=>page.evaluate(([values,ms])=>window.__workspaceTest.command({robot_id:"lan-test",...values},ms),[args,ttl]);
    assert.match((await command({action:"reset_arms"},-5)).error,/expired/);
    assert.match((await command({action:"reset_arms",robot_id:"another"})).error,/Select/);
    assert.equal((await command({action:"preview",side:"left",joint:"shoulder_pan",target:32})).status,"prepared");
    assert.equal((await simTrace()).length,beforeReset);
    assert.equal((await command({action:"inspect"})).arms.open,true);
    // Wait for the new calibration to reach the client, as a UI click does.
    await page.waitForFunction(()=>window.__workspaceTest.command({robot_id:"lan-test",action:"inspect"}).arms?.canReset);
    const submitted=await command({action:"reset_arms",step:100});
    assert.equal(submitted.status,"requested",JSON.stringify(submitted));
    await page.waitForFunction(n=>window.__workspaceTest.sim.trace.length>n,beforeReset);
    assert.match((await command({action:"reset_arms"})).error,/busy/);
    assert.equal((await command({action:"cancel_arm"})).status,"cancelled");
    const released=(await simTrace()).length;
    await page.waitForTimeout(600);
    assert.equal((await simTrace()).length,released,"Stop reset cancels motion");
    await reset.focus();
    await page.keyboard.press("Enter");
    await stopReset.waitFor();
    await page.keyboard.press("Escape");
    await reset.waitFor();
    await page.waitForTimeout(200);
    assert.equal((await simTrace()).length,released,"Escape cancels during startup");
    await page.evaluate(()=>{window.__workspaceTest.sim.freeze=true;});
    await reset.click();
    await robot.getByText(/Reset stopped · Waiting for feedback/).waitFor({timeout:3000});
    await page.evaluate(()=>{window.__workspaceTest.sim.freeze=false;});
    await page.waitForTimeout(550);
    assert.equal((await simTrace()).length,released,"a frozen counter fails closed until re-pressed");
    await reset.click();
    await page.waitForFunction(n=>window.__workspaceTest.sim.trace.length>n,released);
    await page.evaluate(()=>{window.__workspaceTest.epoch="reset-reconnect";});
    await page.waitForTimeout(280);
    const interrupted=(await simTrace()).length;
    await page.waitForTimeout(650);
    assert.equal((await simTrace()).length,interrupted,"a link change cancels even after reconnection");
    await page.evaluate(()=>{window.__workspaceTest.sim.dropWrist=true;window.__workspaceTest.sim.wristLoad=true;});
    await reset.click();
    await page.waitForTimeout(450);
    await page.evaluate(()=>{window.__workspaceTest.sim.glitch=true;});
    await robot.getByText("Calibration pose reached").waitFor({timeout:12000});
    const resetTrace=(await simTrace()).slice(beforeReset);
    assert.equal(new Set(resetTrace.map(t=>t.key)).size,12);
    const wrist=resetTrace.filter(t=>t.key==="left_wrist_flex.pos" && t.goal===0);
    assert(wrist.length>=2 && wrist[1].at-wrist[0].at>=100,"renew the missed wrist endpoint without advancing it");
    assert(resetTrace.every(t=>Math.abs(t.goal-t.position)<=12.001));
    const paired=resetTrace.filter(t=>t.key.includes("wrist_flex"));
    assert(paired[0].key.startsWith("left") && paired[1].key.startsWith("right"));
    assert(Math.abs(paired[0].goal-paired[0].position-(-3.4))<.01);
    assert(paired[1].at-paired[0].at>=24 && paired[1].at-paired[0].at<210);
    const final=resetTrace.slice(interrupted-beforeReset);
    assert(final.filter(t=>t.key.includes("shoulder_lift")).every(t=>Math.abs(t.goal)<=100));
    assert(await page.evaluate(()=>{
      const sim=window.__workspaceTest.sim;
      return !sim.glitch && Object.entries(sim.axes).every(([k,m])=>k==="left_wrist_flex.pos"?m.position===.93:Math.abs(m.position-sim.pose[k])<=.7);
    }));
    console.log("PASS paired calibration reset, cancellation, loaded wrist, stale feedback, epoch fence and transient read recovery");
    await page.evaluate(()=>{window.__workspaceTest.sim.on=false;});
  }
  console.log("PASS clockwise LiDAR, absolute joint target, held jog and release");
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.some(c=>c.command==='install_package')),false,'Built-in driving never requests LeRobot installation');
  await setting("Camera teleoperator");

  assert.equal(await robot.getByLabel('OpenAI API key').count(),0);
  await robot.getByRole('button',{name:'Preview',exact:true}).click();
  await robot.getByText('Local preview').waitFor();
  await forwardButton.click({timeout:4000});
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.some(c=>c.args?.area==='camera')),false);
  await robot.getByRole('button',{name:'Camera off',exact:true}).click();
  await robot.getByRole('button',{name:'AI gestures',exact:true}).click();
  assert.equal(await forwardButton.count(),0);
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
  await view("Status");
  await page.waitForFunction(()=>!window.__workspaceTest.camera.armed);
  await setting("Camera teleoperator");
  await robot.getByRole("button",{name:"AI gestures",exact:true}).click();
  await robot.getByRole('button',{name:'Preview',exact:true}).click();
  await robot.getByText('Local preview').waitFor();
  await robot.getByRole('button',{name:'Start teleoperator'}).click();
  await robot.getByRole('button',{name:'Stop teleoperator'}).waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await page.waitForFunction(()=>!window.__workspaceTest.camera.armed && !document.querySelector('.operator-video video').srcObject);
  await view("Status");
  console.log('PASS credential-free manual camera teleoperation, optional AI gestures, frame sampling, delegation, blur and tab teardown');
  const callsFor = name=>page.evaluate(name=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name===name).length,name);
  assert.equal(await callsFor("get_robot_actions"),0);
  assert.equal(await callsFor("get_robot_events"),0);
  assert.equal(await robot.getByText("Telemetry and history").count(),0);
  await robot.getByText("Connection details").click();
  await robot.getByText("Commands / observations").waitFor();
  const hardware=robot.getByRole("region",{name:"Hardware connections"});
  const previousCount=await hardware.locator("header strong").innerText();
  await page.evaluate(()=>{window.__workspaceTest.missingStatus=true;window.dispatchEvent(new Event("online"));});
  await robot.getByText("Desktop read delayed").waitFor({timeout:1500});
  assert.equal(await hardware.locator("header strong").innerText(),previousCount);
  assert.equal(await robot.getAttribute("data-link-gap"),"true");
  await page.evaluate(()=>window.__workspaceTest.missingStatus=false);
  await robot.getByText("Desktop read delayed").waitFor({state:"detached",timeout:850});
  assert(await robot.getByText("Commands / observations").isVisible());
  console.log("PASS immediate null status recovery and stable hardware details");
  assert.equal(await robot.locator(".station-health dd").count(),22);
  assert.equal(await callsFor("get_robot_actions"),0);
  assert.equal(await callsFor("get_robot_events"),0);
  await view("Controls");
  assert.equal(await robot.locator(".robot-camera-grid + .robot-manual-controls").count(),1);
  await robot.getByRole("button",{name:"Teleoperator",exact:true}).click();
  assert.equal(await robot.locator(".robot-camera-grid + .robot-manual-controls").count(),1);
  assert.equal(await robot.getByRole('button',{name:'Start teleop',exact:true}).count(),0);
  await robot.getByRole("button",{name:"Install LeRobot",exact:true}).waitFor();
  await robot.getByRole("button",{name:"Teleoperator",exact:true}).click();
  assert.equal(await robot.isVisible(),true);
  await page.waitForFunction(()=>{const image=document.querySelector('img[alt="Front left robot camera"]');return image?.complete&&image.naturalWidth>0;});
  await page.screenshot({path:join(tmpdir(), 'sourccey-robot-panel.png')});
  const connects = await callsFor("connect_robot");
  const camera = robot.locator('.robot-camera-tile img').first();
  await camera.waitFor();
  await page.evaluate(()=>{window.__workspaceTest.commandsDown=true;});
  await page.waitForFunction(()=>document.querySelector('[aria-label="Move forward"]').disabled);
  assert.equal(await forwardButton.evaluate(b=>getComputedStyle(b).opacity),"1");
  assert.equal(await robot.getByText(/Reconnecting|Targets are editable|Link offline/).count(),0);
  assert.equal(await robot.getAttribute("data-link-gap"),"true");
  await page.waitForTimeout(1100);
  assert.equal(await robot.getAttribute("data-link-gap"),"true");
  await robot.locator(".drive-hint").filter({hasText:"Control link offline"}).waitFor();
  assert(await robot.getByLabel('Move forward',{exact:true}).isDisabled());
  const frames = await callsFor("get_robot_camera");
  await page.waitForFunction(n=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name==="get_robot_camera").length>n,frames);
  await page.evaluate(()=>{window.__workspaceTest.stale=true;});
  await robot.getByText('Last frame · stale',{exact:true}).first().waitFor();
  assert(await camera.isVisible());
  await page.evaluate(()=>window.__workspaceTest.dropDiscovery());
  await page.waitForTimeout(1800);
  assert.equal(await callsFor("connect_robot"),connects);
  await page.evaluate(()=>Object.assign(window.__workspaceTest,{stale:false,commandsDown:false,epoch:'second'}));
  assert(await robot.isVisible());
  await page.waitForFunction(()=>!document.querySelector('[aria-label="Move forward"]').disabled);
  await page.evaluate(()=>{window.__workspaceTest.stale=true;});
  await page.waitForFunction(()=>document.querySelector('[aria-label="Move forward"]').disabled);
  await robot.locator(".drive-hint").filter({hasText:"Waiting for live observations"}).waitFor();
  assert.equal(await robot.getByRole('button',{name:'Stop robot',exact:true}).isEnabled(),true);
  await robot.getByRole('button',{name:'Stop robot',exact:true}).click();
  await page.evaluate(()=>{window.__workspaceTest.stale=false;});
  const movementCalls = () => page.evaluate(()=>window.__workspaceTest.calls.filter(c=>['drive_robot','step_robot_joint','start_lerobot_policy'].includes(c.args?.body?.name)).length);
  const beforeHelpers=await movementCalls();
  await setting("Images");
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
  console.log('PASS live hardware, connection details without history, cameras, package gate, and stale-link controls');
  if(!await page.locator('#workspace-navigation').isVisible()) await page.getByRole('button',{name:'Open navigation',exact:true}).click();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Packages', exact: true }).click();
  const packages = page.getByRole('dialog');
  await packages.getByRole('heading', { name: 'Packages', exact: true }).waitFor();
  assert.equal(await packages.getByText('Coming soon', { exact: true }).count(), 0);
  assert.equal(await packages.getByRole('heading',{name:'Robot Harness',exact:true}).count(),0);
  await packages.getByRole('button',{name:'Manage Sourccey SLAM',exact:true}).click();
  assert.equal(await packages.getByRole('heading',{name:'AI models',exact:true}).count(),0,'SLAM does not show LeRobot model controls');
  const slamActions=()=>page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.command==="studio_slam").map(c=>c.args.action));
  await packages.getByRole("button",{name:"Install from file"}).click();
  await packages.getByRole("button",{name:"Start viewer"}).click();
  await packages.getByRole("button",{name:"Stop SLAM"}).click();
  assert.deepEqual(await slamActions(),["import","start","stop"]);
  await packages.getByRole("button",{name:"Start mapping"}).click();
  await packages.getByText(/LiDAR only · Tracking/).waitFor();
  assert((await slamActions()).includes("scan"));
  await page.evaluate(()=>window.__workspaceTest.epoch="new-link");
  await page.waitForFunction(()=>window.__workspaceTest.slamOwned===false,null,{timeout:9000});
  await page.waitForTimeout(750);
  assert.equal((await slamActions()).at(-1),"stop");
  console.log("PASS mapping stops on robot link change without resuming");
  await packages.getByRole("button",{name:"Start mapping"}).click();
  await packages.getByText(/LiDAR only · Tracking/).waitFor();
  await packages.getByRole("button",{name:"Stop SLAM"}).click();
  await packages.getByRole("button",{name:"Remove",exact:true}).click();
  await packages.getByRole("button",{name:"Confirm removal",exact:true}).click();
  await packages.getByRole("button",{name:"Install from file"}).waitFor();
  assert.equal((await slamActions()).at(-1),"remove");
  console.log("PASS local SLAM package, viewer without input, opt-in mapping, stop and uninstall");
  await packages.getByText("Connect an existing service",{exact:true}).click();
  await packages.getByRole('spinbutton',{name:'SLAM port',exact:true}).fill('17411');
  await packages.getByRole('button',{name:'Connect SLAM',exact:true}).click();
  await packages.getByRole('alert').filter({hasText:'SLAM is not available'}).waitFor();
  await packages.getByRole('spinbutton',{name:'SLAM port',exact:true}).fill('7410');
  await packages.getByRole('button',{name:'Connect SLAM',exact:true}).click();
  await packages.getByRole('button',{name:'Open map',exact:true}).click();
  await packages.getByRole('button',{name:'Disconnect SLAM',exact:true}).click();
  await packages.getByText('Connect an existing service',{exact:true}).click();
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
  await view("Controls");
  await robot.getByRole("button",{name:"Teleoperator",exact:true}).click();
  await page.waitForFunction(()=>{const input=document.querySelector('[aria-label="Left leader port"]');return input&&!input.matches(':disabled');});
  await robot.getByRole('button',{name:'Find teleoperator'}).click();
  await robot.getByText(/Both leaders detected/).waitFor();
  assert.equal(await robot.getByLabel('Left leader port').inputValue(),'COM3');
  assert.equal(await robot.getByLabel('Right leader port').inputValue(),'COM4');
  await robot.getByRole('textbox',{name:'Left leader port'}).fill('/dev/ttyACM0');
  await robot.getByRole('textbox',{name:'Right leader port'}).fill('/dev/ttyACM1');
  await robot.getByRole('button',{name:'Start teleop',exact:true}).click();
  await robot.getByRole('button',{name:'Teleop key w',exact:true}).waitFor();
  await robot.getByRole('button',{name:'Teleop key w',exact:true}).hover();
  await page.mouse.down(); await page.mouse.up();
  const releases = await page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name==='set_lerobot_teleop_keys'&&c.args.body.arguments.keys.length===0).length);
  await robot.getByRole("button",{name:"Teleoperator",exact:true}).click();
  await page.waitForFunction(count=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name==='set_lerobot_teleop_keys'&&c.args.body.arguments.keys.length===0).length>count,releases);
  await robot.getByRole("button",{name:"Teleoperator",exact:true}).click();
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
  const bottomNav=page.locator('.simple-navigation-bottom > button');
  assert.deepEqual(await bottomNav.allTextContents(),['GPU & System','Agents','Settings']);
  const [gpuBox,agentsBox,settingsBox]=await bottomNav.evaluateAll(buttons=>buttons.map(b=>b.getBoundingClientRect().toJSON()));
  assert.equal(agentsBox.x,settingsBox.x);
  assert(gpuBox.bottom<=agentsBox.y && agentsBox.bottom<=settingsBox.y);
  await bottomNav.getByText('Settings',{exact:true}).click();
  await page.getByRole('button',{name:'Close settings',exact:true}).click();
  await bottomNav.getByText('Agents',{exact:true}).click();
  const agentDialog=page.getByRole('dialog',{name:'Desktop agents'});
  await agentDialog.getByText('Connect an agent',{exact:true}).click();
  assert.equal(await agentDialog.isVisible(),true);
  await page.mouse.click(5,350);
  await agentDialog.waitFor({state:"hidden"});
  await bottomNav.getByText("Agents",{exact:true}).click();
  await page.keyboard.press("Escape");
  await agentDialog.waitFor({state:"hidden"});
  assert.equal(await bottomNav.first().isVisible(),true);
  console.log('PASS stacked navigation persists after Settings, backdrop and Escape');
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: /API key/ }).count(), 0);
  assert.equal(await page.getByText('codex login').count(),0);
  await page.waitForFunction(() => {
    const logos = [...document.querySelectorAll('.agent-option img.agent-logo')];
    return logos.length === 4 && logos.every(img => img.naturalWidth > 0);
  });
  assert.equal(await page.locator('.agent-manager .agent-option').count(),6);
  await page.getByRole('button',{name:'Set up external MCP clients'}).click();
  const mcp = page.getByRole('dialog',{name:'External agents'});
  await mcp.waitFor();
  assert.equal(await mcp.getByLabel('Agent tool access').inputValue(),'robots:read');
  await mcp.getByRole('button',{name:'Close robot connections'}).click();
  await page.evaluate(()=>window.__workspaceTest.holdInstall=true);
  await page.getByRole('button',{name:'Set up Grok Build'}).click();
  await page.getByRole('button',{name:'Install Grok Build'}).click();
  const grok = page.locator('.agent-option').filter({hasText:'Grok Build'});
  await grok.getByText('25%').waitFor();
  await grok.getByRole('button',{name:'Cancel setup for Grok Build'}).click();
  await grok.getByRole('button',{name:'Set up Grok Build'}).waitFor();
  assert.equal(await page.getByRole('dialog',{name:'Desktop agents'}).isVisible(),true);
  await page.evaluate(()=>window.__workspaceTest.holdInstall=false);
  for (const name of ['Grok Build','Google Antigravity']) {
    await page.getByRole('button',{name:'Set up '+name,exact:true}).click();
    await page.getByRole('button',{name:'Install '+name,exact:true}).click();
    await page.getByRole('button',{name:'Open '+name,exact:true}).waitFor();
  }
  await page.getByRole('button',{name:'Set up Claude Code'}).click();
  await page.getByRole('button',{name:'Install Claude Code'}).click();
  await page.getByText('API key required').waitFor();
  assert.equal(await page.getByRole('button',{name:'Open Claude Code'}).count(),0);
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.some(c=>c.command==='agent_setup'&&c.args.action==='login')),false);
  await page.getByRole('button',{name:'Set up Local model'}).click();
  await page.getByText('Start the selected server on this computer, then refresh.').waitFor();
  await page.getByLabel('Server on this computer').selectOption('8080');
  await page.getByRole('combobox',{name:'Model',exact:true}).waitFor();
  assert.equal(await page.getByRole('combobox',{name:'Model',exact:true}).inputValue(),'Inkling 2 Mini');
  await page.getByRole('button',{name:'Close local setup'}).click();
  await page.getByRole('button',{name:'Set up Google Antigravity'}).click();
  await page.getByRole('button',{name:'Open Google Antigravity'}).click();
  await page.getByText('Sign-in was not completed.').waitFor();
  await page.getByRole('button', { name: 'Connect Codex', exact: true }).click();
  await page.getByRole('dialog',{name:'Desktop agents'}).waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.find(c=>c.command==='workspace_request'&&c.args.area==='ai'&&c.args.action==='connect').args.body.provider),'codex');
  await page.getByRole('dialog',{name:'Desktop agents'}).waitFor({state:'hidden'});
  await page.getByRole('combobox',{name:'Chat model'}).waitFor();
  const draft=page.getByRole('textbox', { name: 'Message your robot' });
  assert.equal(await page.getByText("Connect an agent",{exact:true}).count(),0);
  if(await page.getByRole("button",{name:"Open navigation",exact:true}).isVisible())
    await page.getByRole("button",{name:"Open navigation",exact:true}).click();
  await bottomNav.getByText("Agents",{exact:true}).click();
  await agentDialog.getByRole("heading",{name:"Manage agents"}).waitFor();
  await agentDialog.getByRole("button",{name:"Close AI connections"}).click();
  const mic=page.getByRole("button",{name:"Robot microphone",exact:true});
  const voicePanel=page.getByRole("region",{name:"Voice input"});
  const chatCount=()=>page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.command==="workspace_request"&&c.args.action==="chat").length);
  const beforeVoice=await chatCount();
  const panelBeforeTools=await robot.isVisible();
  await page.getByRole("button",{name:"Tools",exact:true}).click();
  assert(await page.getByRole("switch",{name:"Robot tools",exact:true}).isChecked());
  await page.getByText("Telemetry live",{exact:true}).waitFor({timeout:3000});
  await page.keyboard.press("Escape");
  assert.equal(await robot.isVisible(),panelBeforeTools,"Closing tools preserves the robot panel");
  await draft.fill("Existing draft.");
  await mic.click();
  await voicePanel.getByRole("button",{name:/Install Whisper Base/}).click();
  await voicePanel.getByRole("button",{name:"Test sample"}).click();
  await voicePanel.getByText(/Sample · Hello world/).waitFor();
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.some(c=>c.command==="voice_input")),false);
  await voicePanel.getByRole("button",{name:"Record",exact:true}).click();
  await voicePanel.getByText(/Listening/).waitFor();
  assert.equal(await draft.isEditable(),false);
  await voicePanel.getByRole("button",{name:"Done"}).click();
  await voicePanel.waitFor({state:"detached"});
  assert.equal(await draft.inputValue(),"Existing draft. Look at the door.");
  assert.equal(await draft.isEditable(),true);
  for(const exit of ["cancel","blur","epoch"]){
    await mic.click();

    await voicePanel.getByText(/Listening/).waitFor();
    if(exit==="epoch")await page.evaluate(()=>{window.__workspaceTest.epoch="dictation-changed";});
    else if(exit==="blur")await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
    else await voicePanel.getByRole("button",{name:"Cancel dictation"}).click();
    await voicePanel.waitFor({state:"detached",timeout:5000});
    assert.equal(await draft.inputValue(),"Existing draft. Look at the door.");
  }
  assert.equal(await chatCount(),beforeVoice);
  await draft.fill("");
  console.log("PASS optional Whisper, sample without mic, editable append, cancel, blur, epoch and no auto-submit");
  const detailsBeforeGPU=await robot.isVisible();
  await page.getByRole("button",{name:"GPU & System"}).click();
  const stats=page.getByRole("region",{name:"System performance"});
  await stats.getByText("Fake GPU").waitFor({timeout:4000});
  await page.evaluate(()=>{Object.assign(window.__workspaceTest,{epoch:"idle-voice-gap",transportEpoch:"same-link"});window.dispatchEvent(new Event("online"));});
  await page.waitForTimeout(1300);
  assert(await stats.getByText("Fake GPU").isVisible());
  await page.keyboard.press("Escape");
  await stats.waitFor({state:"hidden"});
  assert.equal(await robot.isVisible(),detailsBeforeGPU,"Escape closes performance only");
  await page.getByRole("button",{name:"Voice mode"}).click();
  const menu=page.getByRole("region",{name:"Voice mode selection"});
  assert.equal(await menu.getByRole("button").count(),2);
  await menu.getByRole("button",{name:/Conversation/}).click();
  assert.equal(await voicePanel.count(),0);
  await page.getByRole("button",{name:"Start conversation",exact:true}).click({timeout:4000});
  await voicePanel.getByText(/Listening/).waitFor({timeout:4000});
  await page.evaluate(()=>{window.__workspaceTest.epoch="new-motion-only";window.dispatchEvent(new Event("online"));});
  await page.waitForTimeout(1250);
  await voicePanel.getByRole("button",{name:"Send now"}).waitFor({timeout:1000});
  const phrase=async text=>{
    await voicePanel.getByText(/Listening/).waitFor({timeout:4000});
    await page.waitForFunction(()=>document.querySelector(".voice-graph i:last-child")?.clientHeight>10,null,{timeout:1500});
    await page.evaluate(t=>window.__workspaceTest.voiceResolve({text:t}),text);
  };
  await phrase("This should stay unsent.");
  await voicePanel.getByText("Sending automatically…").waitFor({timeout:2500});
  assert.equal(await draft.inputValue(),"This should stay unsent.");
  await voicePanel.getByRole("button",{name:"Stop conversation"}).click();
  await page.waitForTimeout(1300);
  assert.equal(await chatCount(),beforeVoice);
  assert.equal(await draft.inputValue(),"");
  await page.getByRole("button",{name:"Start conversation",exact:true}).click();
  await phrase("Discard on close.");
  await voicePanel.getByText("Sending automatically…").waitFor({timeout:2500});
  await page.evaluate(()=>window.dispatchEvent(new Event("pagehide")));
  await voicePanel.waitFor({state:"detached",timeout:2000});
  await page.waitForTimeout(1300);
  assert.equal(await chatCount(),beforeVoice);
  assert.equal(await draft.inputValue(),"");
  await page.getByRole("button",{name:"Start conversation",exact:true}).click();
  await voicePanel.getByText(/Listening/).waitFor({timeout:4000});
  await page.evaluate(()=>{
    Object.defineProperty(document,"hasFocus",{configurable:true,value:()=>false});
    window.dispatchEvent(new Event("blur"));
  });
  await page.waitForTimeout(350);
  await phrase("Discard on lock.");
  await voicePanel.getByText("Sending automatically…").waitFor({timeout:2500});
  await page.evaluate(()=>{window.__workspaceTest.locked=true;});
  await voicePanel.getByText("Paused while locked").waitFor({timeout:3500});
  assert.equal(await chatCount(),beforeVoice);
  await page.evaluate(()=>{window.__workspaceTest.locked=false;});
  await phrase("Tell me a short joke.");
  await voicePanel.getByText("Sending automatically…").waitFor({timeout:2500});
  assert.equal(await draft.inputValue(),"Tell me a short joke.");
  await page.evaluate(()=>{
    Object.defineProperty(document,"hidden",{configurable:true,value:true});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  assert.equal(await chatCount(),beforeVoice);
  await page.getByText("Here is a short joke.",{exact:true}).waitFor({timeout:4000});
  assert.equal(await draft.inputValue(),"");
  await phrase("Can you turn the tools on for me?");
  await voicePanel.getByText("Sending automatically…").waitFor({timeout:2500});
  assert.equal(await draft.inputValue(),"Can you turn the tools on for me?");
  const toolReply="Robot tools are on and telemetry is live.";
  await page.getByText(toolReply,{exact:true}).waitFor({timeout:4000});
  assert.equal(await draft.inputValue(),"");
  await phrase("Whose turn is it?");
  await page.getByText("Your turn.",{exact:true}).waitFor({timeout:4000});
  await phrase("Can you turn robot telemetry on?");
  await voicePanel.getByText(/Listening/).waitFor({timeout:4500});
  assert.equal(await chatCount(),beforeVoice+2);
  await page.evaluate(()=>{window.__workspaceTest.voiceFixture={
    "left_shoulder_pan.pos":14.25,"right_shoulder_pan.pos":-3,
    "left_shoulder_lift.pos":-45,"right_shoulder_lift.pos":52
  };});
  await phrase("Compare the two shoulder pan and motor readings.");
  const shoulders="Left pan 14.25, lift -45. Right pan -3, lift 52.";
  await page.getByText(shoulders,{exact:true}).waitFor({timeout:5000});
  await page.evaluate(()=>{delete window.__workspaceTest.voiceFixture;});
  await phrase("What's your battery percentage?");
  await voicePanel.getByText("Sending automatically…").waitFor({timeout:2500});
  await page.getByRole("button",{name:"Send message",exact:true}).click();
  await page.getByText("My battery is at 75 percent.",{exact:true}).waitFor({timeout:4000});
  await voicePanel.getByText(/Listening/).waitFor({timeout:4000});
  await page.evaluate(()=>{
    delete document.hidden;
    delete document.hasFocus;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  console.log("PASS conversation survives blur, lock pause and minimized replies");
  const voiceReview=page.getByRole("region",{name:"Voice camera permission"});
  const newVoicePhotos=()=>page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.action==="chat"&&c.args.body.studioContext?.voiceImageOnly).map(c=>c.args.body.studioContext.image.camera));
  const listenAgain=()=>voicePanel.getByText(/Listening/).waitFor({timeout:6000});
  await phrase("Describe to me what is in the front camera.");
  await voiceReview.waitFor({timeout:3000});
  await page.waitForTimeout(1450);
  assert.equal(await chatCount(),beforeVoice+3);
  await voiceReview.getByRole("button",{name:"Skip"}).click();
  await listenAgain();
  await phrase("Describe the front left camera.");
  await voiceReview.getByRole("button",{name:"Allow once"}).click({timeout:3000});
  await listenAgain();
  assert.deepEqual(await newVoicePhotos(),["front_left"]);
  await phrase("Describe the front left camera.");
  await voiceReview.getByRole("button",{name:"Allow this session"}).click({timeout:3000});
  await listenAgain();
  await page.evaluate(()=>{window.__workspaceTest.stale=true;window.dispatchEvent(new Event("online"));});
  await page.waitForTimeout(3100);
  await listenAgain();
  await page.evaluate(()=>{
    const s=window.__workspaceTest;
    s.voiceReject("Microphone interrupted.");
    s.stale=false;s.epoch="renewed";s.transportEpoch="new-socket";
    window.dispatchEvent(new Event("online"));
  });
  await page.waitForTimeout(750);
  await listenAgain();
  await page.evaluate(()=>{
    Object.defineProperty(document,"hasFocus",{configurable:true,value:()=>false});
    Object.defineProperty(document,"hidden",{configurable:true,value:true});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await phrase("Describe the front camera.");
  await page.waitForTimeout(250);
  await listenAgain();
  assert.deepEqual(await newVoicePhotos(),["front_left","front_left","front_left"]);
  await page.evaluate(()=>{
    delete document.hasFocus;delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await phrase("Describe the left wrist camera.");
  await voiceReview.getByRole("button",{name:"Skip"}).click({timeout:3000});
  await listenAgain();
  console.log("PASS voice preflight, skip, once, scoped background sharing and microphone recovery");
  await phrase("Move forward");
  await voicePanel.getByText(/Voice movement is off. Enable it/).waitFor({timeout:3000});
  await listenAgain();
  await phrase("Reset the arms");
  await page.getByText(/I didn’t run that action/).first().waitFor({timeout:4000});
  await listenAgain();
  await voicePanel.getByText(/Voice movement off/).waitFor();
  assert.equal(await draft.inputValue(),"");
  await voicePanel.getByRole("button",{name:"Stop conversation"}).click();
  assert.equal(await chatCount(),beforeVoice+6);
  assert.deepEqual(await page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.action==="audio").map(c=>c.args.body.text)),["Here is a short joke.",toolReply,"Your turn.",toolReply,shoulders,"My battery is at 75 percent.",...Array(3).fill("I see the front left fixture."),"Voice movement is off. Enable it in Tools under Permissions, then ask again.","I didn’t run that action. I’m still listening."]);
  await draft.fill("");
  console.log("PASS conversation, levels, hardware, battery playback and unsupported actions keep listening");
  await page.getByRole("button",{name:"Tools",exact:true}).click();
  await page.getByRole("button",{name:/^Permissions/}).click();
  const panelAccess=page.getByRole("region",{name:"Session permissions"});
  await panelAccess.getByRole("checkbox",{name:"Voice · Front bottom"}).check();
  assert(!(await panelAccess.getByRole("checkbox",{name:"Chat · Front bottom"}).isChecked()));
  await page.keyboard.press("Escape");
  await page.evaluate(()=>{
    window.__workspaceTest.voiceFixture={"left_shoulder_pan.pos":11.5,"right_shoulder_pan.pos":-12,"left_elbow_flex.pos":32};
    window.dispatchEvent(new Event("online"));
  });
  const priorTurns=await chatCount();
  await page.getByRole("button",{name:"Start conversation",exact:true}).click();
  await phrase("Hi Sorsy, what is your name?");
  await page.getByText("My name is Sourccey.",{exact:true}).waitFor({timeout:3500});
  await phrase("Can you describe what you're seeing in your front bottom camera?");
  await page.getByText("I see the front bottom fixture.",{exact:true}).waitFor({timeout:5000});
  await phrase("Excellent. What are your arm position values at?");
  await page.getByText(/Left arm, shoulder pan 11.5.*elbow 32.*Right arm, shoulder pan -12/).first().waitFor({timeout:5000});
  await listenAgain();
  const replies=await page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.action==="audio").slice(-3).map(c=>c.args.body.text));
  assert.equal(replies[0],"My name is Source-ee.");
  assert.equal(replies[1],"I see the front bottom fixture.");
  assert.match(replies[2],/Left arm, shoulder pan 11.5.*Right arm, shoulder pan -12/);
  assert.equal(await chatCount(),priorTurns+1);
  assert.equal(await draft.inputValue(),"");
  await voicePanel.getByRole("button",{name:"Stop conversation"}).click();
  await page.evaluate(()=>{delete window.__workspaceTest.voiceFixture;});
  console.log("PASS name, front bottom image, spoken arm values and automatic fourth listen");
  const voiceDrives=()=>page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name==="drive_robot" && c.args.body.arguments.duration_ms<=350).map(c=>c.args.body.arguments));
  const driveCard=voicePanel.getByRole("group",{name:"Voice movement review"});
  const liveDrive=page.getByRole("group",{name:"Active timed move"});
  const beforeMovement=await chatCount();
  await page.getByRole("button",{name:"Tools",exact:true}).click();
  await page.getByRole("button",{name:/^Permissions/}).click();
  const voiceSwitch=panelAccess.getByRole("switch",{name:"Voice movement",exact:true});
  const backgroundSwitch=panelAccess.getByRole("switch",{name:"Background voice movement",exact:true});
  assert.equal(await backgroundSwitch.count(),0);
  assert(!(await voiceSwitch.isChecked()));
  const rememberSwitch=panelAccess.getByRole("switch",{name:"Remember permissions on this PC"});
  assert(await rememberSwitch.isChecked());
  await voiceSwitch.check();
  await panelAccess.getByLabel("Voice movement threshold").selectOption("5");
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("studio.permissions.v1.")).some(k=>JSON.parse(localStorage.getItem(k)).voiceSeconds===5)),true);
  await voiceSwitch.uncheck();
  // Test temporary permissions separately from the default saved settings.
  await rememberSwitch.uncheck();
  await voiceSwitch.check();
  const voiceLimit=panelAccess.getByLabel("Voice movement threshold");
  assert.equal(await voiceLimit.inputValue(),"60");
  await voiceLimit.selectOption("5",{timeout:3000});
  await voiceLimit.selectOption("60");
  assert(!(await panelAccess.getByRole("switch",{name:"Timed drives"}).isChecked()));
  await page.keyboard.press("Escape");
  // Earlier manual driving checks leave the speed at Fast.
  await robot.getByRole("button",{name:"Medium",exact:true}).click();
  await page.getByRole("button",{name:"Start conversation",exact:true}).click();
  const baseCount=(await voiceDrives()).length;
  for(const text of ["Hi Soresy, can you move back one second to your little club?","Please move back to one second."]){
    const previous=(await voiceDrives()).length;
    await phrase(text);
    await liveDrive.waitFor({timeout:5000});
    await listenAgain();
    assert((await voiceDrives()).length>previous);
    assert.equal(await voicePanel.getByRole("alert").count(),0);
  }
  const pulses=await voiceDrives();
  assert(pulses.length>baseCount);
  assert.deepEqual([...new Set(pulses.slice(baseCount).map(d=>d.direction+" "+d.speed))],["backward 0.9"]);
  await phrase("Move forward then turn left");
  await page.getByText(/Please say one move at a time/).first().waitFor({timeout:4000});
  await listenAgain();
  assert.equal((await voiceDrives()).length,pulses.length);
  for(const text of [
    "SUSSI, you're a little far away. Can you move forward a little bit?",
    "Sorsy, you're a little far away. Can you move forward a tiny bit?",
    "Sorsy, you're a little far away. Can you move a little closer?",
    "Hi Sourccey, you are a little far away, can you move closer",
    "We're a little far away. Can you move closer?",
    "Sushi, you're a little far away. Can you move closer?",
    "Move forward", "Could you scoot a tiny bit forward?"
  ]){
    const previous=(await voiceDrives()).length;
    await phrase(text);
    await driveCard.getByText(/Starting shortly/).waitFor({timeout:3000});
    assert.equal(await driveCard.getByRole("button",{name:"Allow once"}).count(),0);
    assert.match(await driveCard.innerText(),/forward · 1 s/i);
    await liveDrive.waitFor({timeout:5000});
    await listenAgain();
    assert((await voiceDrives()).length>previous);
  }
  const straight=await voiceDrives();
  assert.deepEqual([...new Set(straight.slice(pulses.length).map(d=>d.direction+" "+d.speed))],["forward 0.9"]);
  const askSide=async text=>{
    const count=(await voiceDrives()).length;
    const prompts=page.getByText("Which way should I turn, left or right? You can include a duration.",{exact:true});
    const n=await prompts.count();
    await phrase(text);
    await prompts.nth(n).waitFor({timeout:4000});
    await listenAgain();
    assert.equal((await voiceDrives()).length,count);
  };
  const checkTurn=async(text,direction)=>{
    const count=(await voiceDrives()).length;
    await phrase(text);
    await driveCard.getByText(/Starting shortly/).waitFor({timeout:3000});
    await liveDrive.waitFor({timeout:5000});
    await listenAgain();
    assert.deepEqual([...new Set((await voiceDrives()).slice(count).map(d=>d.direction))],[direction]);
  };
  await askSide("Sorsy, can you turn around?");
  await checkTurn("Left for five seconds.","turn_left");
  await askSide("Excellent sourcing, but you're facing away. Can you rotate?");
  await checkTurn("Clockwise.","turn_right");
  await askSide("Can you rotate a tiny bit?");
  await checkTurn("To your left.","turn_left");
  await checkTurn("Can you rotate to face speed to the left a tiny bit?","turn_left");
  await checkTurn("and you rotate to the left.","turn_left");
  const beforeNoise=(await voiceDrives()).length;
  await phrase(">> [INAUDIBLE] >> [INAUDIBLE]");
  await voicePanel.getByText(/Robot mic couldn’t hear clearly/).waitFor({timeout:2500});
  await listenAgain();
  assert.equal((await voiceDrives()).length,beforeNoise);
  assert.equal(await chatCount(),beforeMovement);
  await askSide("Source now. Can you turn around here?");
  await checkTurn("and clockwise.","turn_right");
  await askSide("- Sure, see, can you turn carquoise?");
  await checkTurn("counter clock wise.","turn_left");
  await checkTurn("Sourcing. Can you turn clockwise?","turn_right");
  await checkTurn("and clockwise.","turn_right");
  const afterNudge=await voiceDrives();
  assert.equal(await voicePanel.getByRole("alert").count(),0);
  await phrase("Drive forward for one minute");
  await driveCard.getByText(/Starting shortly/).waitFor({timeout:3000});
  await driveCard.getByRole("button",{name:"Skip"}).click();
  await listenAgain();
  await phrase("Drive forward for 3 seconds");
  await driveCard.getByText(/Starting shortly/).waitFor({timeout:3000});
  await page.keyboard.press("w");
  await listenAgain();
  await phrase("Move forward for 61 seconds");
  await driveCard.getByText(/Safety check/).waitFor({timeout:3000});
  assert.match(await driveCard.innerText(),/61 s/);
  assert.equal((await voiceDrives()).length,afterNudge.length);
  await driveCard.getByRole("button",{name:"Allow once"}).click();
  await liveDrive.waitFor({timeout:3000});
  await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
  await liveDrive.waitFor({state:"hidden",timeout:2000});
  await voicePanel.getByText(/Safety stop/).waitFor({timeout:2500});
  await listenAgain();
  const stoppedCount=(await voiceDrives()).length;
  assert(stoppedCount>afterNudge.length);
  // Blur ends the reviewed drive. A conversation-only grant lasts until Stop.
  await voicePanel.getByText(/Drive ≤ 60 s/).waitFor({timeout:2500});
  await voicePanel.getByRole("button",{name:"Stop conversation"}).click();
  await page.getByRole("button",{name:"Start conversation",exact:true}).click();
  await phrase("Sorsy, you're a little far away. Can you move a little closer?");
  await driveCard.getByText(/Voice movement needs permission/).waitFor({timeout:3000});
  await driveCard.getByRole("button",{name:"Skip"}).click();
  await listenAgain();
  assert.equal((await voiceDrives()).length,stoppedCount);
  await phrase("We're a little far away. Can you move closer?");
  await driveCard.getByRole("button",{name:"Allow up to 3 s this conversation"}).click({timeout:4500});
  await liveDrive.waitFor({timeout:4000});
  await listenAgain();
  await voicePanel.getByText(/Drive ≤ 3 s/).waitFor({timeout:2500});
  await phrase("Sushi, can you pivot a little to your right?");
  await driveCard.getByText(/Starting shortly/).waitFor({timeout:3000});
  await liveDrive.waitFor({timeout:5000});
  await listenAgain();
  assert.deepEqual([...new Set((await voiceDrives()).slice(stoppedCount).map(d=>d.direction))],["forward","turn_right"]);
  await phrase("Drive forward for four seconds.");
  await driveCard.getByText(/up to 3 seconds/).waitFor({timeout:3000});
  await driveCard.getByRole("button",{name:"Skip"}).click();
  await listenAgain();
  assert.equal(await chatCount(),beforeMovement);
  const beforeAI=(await voiceDrives()).length;
  await phrase("Could you give me a little more room?");
  await driveCard.getByText(/Starting shortly/).waitFor({timeout:4000});
  await liveDrive.waitFor({timeout:5000});
  await listenAgain();
  assert.deepEqual([...new Set((await voiceDrives()).slice(beforeAI).map(d=>d.direction))],["backward"]);
  const afterAI=(await voiceDrives()).length;
  await phrase("Ease over to your left a smidgen.");
  await page.getByText(/I’m not sure which way to move/).first().waitFor({timeout:4000});
  await listenAgain();
  await phrase("Could you give me some extra room, a bit more room?");
  await voicePanel.getByText(/Thinking/).waitFor({timeout:3000});
  await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
  await liveDrive.waitFor({timeout:5000});
  await listenAgain();
  assert.deepEqual([...new Set((await voiceDrives()).slice(afterAI).map(d=>d.direction))],["backward"]);
  assert.equal(await chatCount(),beforeMovement+3);
  assert.equal(await draft.inputValue(),"");
  await voicePanel.getByRole("button",{name:"Stop conversation"}).click();
  console.log("PASS local voice drive, full review duration, safety stop, revoked grant and resumed listening");
  const savedPermissions=panelAccess.getByRole("switch",{name:"Remember permissions on this PC"});
  async function checkPanel(){
    await page.getByRole("button",{name:"Tools",exact:true}).click();
    await page.getByRole("button",{name:/^Permissions/}).click();
  }
  await checkPanel();
  assert(!await savedPermissions.isChecked());
  assert(!await voiceSwitch.isChecked());
  const armSwitch=panelAccess.getByRole("switch",{name:"Voice arms",exact:true});
  assert(!await armSwitch.isChecked());
  await voiceSwitch.check();
  assert(!await armSwitch.isChecked());
  await armSwitch.check();
  await panelAccess.getByRole("checkbox",{name:"Voice · Front left"}).check();
  await savedPermissions.check();
  await voiceLimit.selectOption("30");
  await page.keyboard.press("Escape");
  await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
  await page.getByRole("button",{name:"Start conversation",exact:true}).click();
  await phrase("Please move back to one second.");
  await liveDrive.waitFor({timeout:5000});
  await listenAgain();
  // Simulate a person entering view after one rotation step, without camera hardware.
  const searchWorker=route=>route.fulfill({contentType:"application/javascript",body:
    "let frames=0;self.onmessage=({data})=>{data.close();postMessage({people:frames++?[{x:.4,y:.2,w:.2,h:.4,score:.9}]:[]})};postMessage({ready:true})"});
  await page.route("**/vision/person-worker.js",searchWorker);
  await page.evaluate(()=>{window.__workspaceTest.personFixture=true;});
  const beforeSearch=(await voiceDrives()).length;
  await phrase("Can you turn until you find me?");
  await voicePanel.getByRole("button",{name:"Stop search"}).waitFor({timeout:3000});
  await page.getByText("I see a person. I stopped.",{exact:true}).first().waitFor({timeout:6000});
  await listenAgain();
  const steps=(await voiceDrives()).slice(beforeSearch);
  assert.equal(steps.length,1);
  assert.equal(steps[0].direction,"turn_left");
  assert.equal(steps[0].speed,.3);
  assert(steps[0].duration_ms<=180);
  await phrase("Can you turn right until you see me?");
  await voicePanel.getByRole("button",{name:"Stop search"}).click({timeout:3000});
  await listenAgain();
  assert.equal((await voiceDrives()).length,beforeSearch+1);
  await page.unroute("**/vision/person-worker.js",searchWorker);
  await page.evaluate(()=>{window.__workspaceTest.personFixture=false;});
  console.log("PASS voice camera search, one short rotation, person stop and cancellation");
  await page.evaluate(()=>{
    const sim=window.__workspaceTest.sim;
    sim.on=true;sim.trackJog=true;sim.wristLoad=false;
    for(const [key,motor] of Object.entries(sim.axes)){
      const position=key.includes("shoulder_lift")?-10:key.includes("gripper")?20:1.5;
      Object.assign(motor,{position,goal:position,speed:0,deadline:0});
    }
    window.dispatchEvent(new Event("online"));
  });
  await page.waitForFunction(async()=> (await window.__workspaceTest.command({robot_id:"lan-test",action:"inspect"})).arms?.canReset,null,{timeout:6000});
  const armReview=voicePanel.getByRole("group",{name:"Voice arm review"});
  const armStart=(await simTrace()).length;
  const wheelStart=(await voiceDrives()).length;
  await phrase("Are your arms ready?");
  await page.getByText(/left arm is ready, and the right arm is ready/).first().waitFor({timeout:4000});
  await listenAgain();
  await phrase("Can you lift your arm a tiny bit?");
  await page.getByText(/Which arm should I raise/).first().waitFor({timeout:4000});
  await listenAgain();
  assert.equal((await simTrace()).length,armStart);
  await phrase("Both of them, please.");
  await armReview.getByText(/Starting shortly/).waitFor({timeout:4000});
  await listenAgain();
  const raises=(await simTrace()).slice(armStart);
  assert.deepEqual([...new Set(raises.map(m=>m.key))].sort(),["left_shoulder_lift.pos","right_shoulder_lift.pos"]);
  // The simulated encoders round to 0.05. If a reading already equals
  // the goal, the controller intentionally skips a redundant zero step.
  for(const [side,goal] of [["left",-8],["right",-8]]){
    const last=raises.filter(m=>m.key.startsWith(side)).at(-1);
    assert.equal(Math.round(last.goal*20)/20,goal);
    assert.equal(await page.evaluate(key=>window.__workspaceTest.sim.feedback[key],last.key),goal);
  }
  const zeroStart=(await simTrace()).length;
  await phrase("Can you move your left arm gently to zero unit?");
  await armReview.getByText(/5 joints per arm/).waitFor({timeout:4000});
  assert.equal((await simTrace()).length,zeroStart);
  await armReview.getByRole("button",{name:"Allow once"}).click();
  await voicePanel.getByText(/Listening/).waitFor({timeout:15000});
  const zeroed=(await simTrace()).slice(zeroStart);
  assert.equal(new Set(zeroed.map(m=>m.key)).size,5);
  assert(zeroed.every(m=>m.key.startsWith("left_")&&!m.key.includes("gripper")));
  assert(Math.abs(zeroed.at(-1).goal)<=.025);
  const beforeInterrupt=(await simTrace()).length;
  await phrase("Lift your arms a tiny bit.");
  await armReview.getByText(/Starting shortly/).waitFor({timeout:4000});
  await page.keyboard.press("w");
  await page.getByText(/key press or click canceled the arm movement/).first().waitFor({timeout:4000});
  await listenAgain();
  assert.equal((await simTrace()).length,beforeInterrupt);
  await phrase("Lower your right arm by five units.");
  await page.waitForFunction(n=>window.__workspaceTest.sim.trace.length>n,beforeInterrupt,{timeout:5000});
  await page.keyboard.press("w");
  const interruptedArm=(await simTrace()).length;
  await listenAgain();
  assert.equal((await simTrace()).length,interruptedArm);
  await page.evaluate(()=>{window.__workspaceTest.sim.reject=true;});
  await phrase("So, can you lift your arms a little bit?");
  await voicePanel.getByRole("alert").filter({hasText:/robot rejected a command and stopped/}).waitFor({timeout:6000});
  await listenAgain();
  assert.equal(await page.evaluate(()=>window.__workspaceTest.sim.rejections),1);
  await page.evaluate(()=>{window.__workspaceTest.sim.reject=false;});
  assert.equal((await voiceDrives()).length,wheelStart);
  await page.evaluate(()=>{window.__workspaceTest.sim.on=false;});
  console.log("PASS spoken arm clarification, paired lift, left zero, countdown interruption, host rejection without retry and resumed listening");
  const startBackground=(await voiceDrives()).length;
  await page.evaluate(()=>{
    Object.defineProperty(document,"hasFocus",{configurable:true,value:()=>false});
    window.dispatchEvent(new Event("blur"));
  });
  await voicePanel.getByText(/Background enabled/).waitFor();
  await phrase("Sorsy, can you move back a little?");
  await liveDrive.waitFor({timeout:4500});
  // Transition from an unfocused window to minimized during the drive.
  await page.evaluate(()=>{
    Object.defineProperty(document,"hidden",{configurable:true,value:true});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await listenAgain();
  const reverse=(await voiceDrives()).slice(startBackground);
  assert(reverse.length>=3,"background movement must renew the same short command");
  assert.deepEqual([...new Set(reverse.map(d=>d.direction))],["backward"]);
  assert.equal(await voicePanel.getByRole("alert").count(),0);
  await checkTurn("Can you turn it clockwise?","turn_right");
  const afterTurn=(await voiceDrives()).length;
  await phrase("Drive forward for 31 seconds.");
  await voicePanel.getByText(/Open Studio to review this drive/).waitFor({timeout:4000});
  await listenAgain();
  assert.equal((await voiceDrives()).length,afterTurn);
  await page.evaluate(()=>{window.__workspaceTest.sim.on=true;});
  await page.waitForTimeout(1400);
  const beforeLift=(await simTrace()).length;
  await phrase("Lift your left arm a tiny bit.");
  await armReview.getByText(/Starting shortly/).waitFor({timeout:4000});
  await listenAgain();
  const liftCommands=(await simTrace()).slice(beforeLift);
  assert(liftCommands.length>0 && liftCommands.every(m=>m.key==="left_shoulder_lift.pos"));
  await phrase("Move your right arm to zero.");
  await voicePanel.getByText(/Open Studio to review this arm request/).waitFor({timeout:4000});
  await listenAgain();
  assert.equal((await simTrace()).length,beforeLift+liftCommands.length);
  await page.evaluate(()=>{window.__workspaceTest.sim.on=false;});
  await phrase("Move backward for five seconds.");
  await liveDrive.waitFor({timeout:5000});
  await page.evaluate(()=>{window.__workspaceTest.locked=true;});
  await liveDrive.waitFor({state:"hidden",timeout:1500});
  const stoppedOnLock=(await voiceDrives()).length;
  await page.waitForTimeout(500);
  assert.equal((await voiceDrives()).length,stoppedOnLock);
  await page.evaluate(()=>{
    window.__workspaceTest.locked=false;
    delete document.hasFocus;delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await listenAgain();
  await voicePanel.getByRole("button",{name:"Stop conversation"}).click();
  await checkPanel();
  assert.equal(await backgroundSwitch.count(),0);
  assert(await voiceSwitch.isChecked());
  assert(await armSwitch.isChecked());
  assert.equal(await voiceLimit.inputValue(),"30");
  console.log("PASS background drive, minimized turn and lift, review limits and Windows lock stop");
  await panelAccess.getByRole("button",{name:"Reset all permissions"}).click();
  assert(!await armSwitch.isChecked());
  assert(!await savedPermissions.isChecked());
  assert(!await voiceSwitch.isChecked());
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith("studio.permissions.v1."))),false);
  await page.keyboard.press("Escape");
  console.log("PASS saved movement, restored threshold, fresh command after blur, reset all");
  const beforeReview=await page.evaluate(()=>window.__workspaceTest.sim.trace.length);
  await draft.fill("Request paired reset");
  await page.getByRole('button',{name:'Send message'}).click();
  const review=page.getByRole("group",{name:"Review Studio action"});
  await review.getByRole("button",{name:"Allow once"}).waitFor({timeout:5000});
  assert.equal(await review.getByRole("button",{name:"Allow this session"}).count(),0);
  assert.equal(await page.evaluate(()=>window.__workspaceTest.sim.trace.length),beforeReview);
  await review.getByRole("button",{name:"Cancel"}).click();
  await review.waitFor({state:"hidden"});
  const agentDrives=()=>page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.body?.name==="drive_robot" && c.args.body.arguments.duration_ms<=350).map(c=>c.args.body.arguments));
  const beforeDrive=(await agentDrives()).length;
  await draft.fill("Move forward for 1 second please");
  await page.getByRole("button",{name:"Send message",exact:true}).click();
  await review.getByText("Move forward · 90% · 1 s").waitFor({timeout:5000});
  await robot.getByRole("button",{name:"Disable controls",exact:true}).waitFor({timeout:5000});
  assert.equal((await agentDrives()).length,beforeDrive);
  await review.getByRole("button",{name:"Allow this session"}).click();
  await page.locator(".tool-trace").filter({hasText:"Submitted"}).last().waitFor({timeout:4000});
  const drives=await agentDrives();
  assert(drives.length>beforeDrive);
  assert.equal(drives.at(-1).robot_id,"lan-test");
  assert.equal(drives.at(-1).speed,.9);
  assert.equal(drives.at(-1).direction,"forward");
  await page.getByRole("group",{name:"Active timed move"}).waitFor({state:"hidden"});
  const search=page.getByRole("searchbox",{name:"Search chat and activity"});
  await search.fill("exec reported");
  assert.equal(await page.locator(".tool-trace").count(),1);
  await search.fill("duration checking");
  await page.getByText("Checking the requested duration.",{exact:true}).waitFor();
  await search.fill("drive robot proposed");
  assert.equal(await page.locator(".tool-trace").count(),1);
  await search.fill("never-index");
  assert.equal(await page.locator(".tool-trace").count(),0);
  await search.fill("");
  await robot.getByRole("button",{name:"Medium",exact:true}).click();
  await page.getByRole("button",{name:"Tools · Auto",exact:true}).waitFor();
  await draft.fill("Move forward for 2 seconds please");
  const startCount=(await agentDrives()).length;
  await page.getByRole("button",{name:"Send message",exact:true}).click();
  const moving=page.getByRole("group",{name:"Active timed move"});
  await moving.waitFor({timeout:3500});
  await page.waitForTimeout(1200);
  assert(await moving.isVisible());
  assert((await agentDrives()).length>=startCount+5);
  await moving.waitFor({state:"hidden",timeout:2000});
  const after=(await agentDrives()).length;
  await page.waitForTimeout(350);
  assert.equal((await agentDrives()).length,after);
  await draft.fill("Move forward for 3 seconds please");
  await page.getByRole("button",{name:"Send message",exact:true}).click();
  await review.waitFor({timeout:4000}); // provider returned 1000 instead of 3000
  await review.getByRole("button",{name:"Cancel"}).click();
  assert.equal((await agentDrives()).length,after);
  await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
  await page.getByRole("button",{name:"Tools",exact:true}).waitFor();
  if(await page.getByRole("button",{name:"Open navigation",exact:true}).isVisible())
    await page.getByRole("button",{name:"Open navigation",exact:true}).click();
  const conversationList=page.getByRole("button",{name:"Conversations",exact:true});
  await conversationList.click();
  await page.getByRole("button",{name:"View all chats",exact:true}).click();
  const archive=page.getByRole("dialog",{name:"Conversation history"});
  await archive.getByRole("searchbox").fill("drive robot submitted");
  await archive.locator(".history-rows>div button:first-child").first().click();
  await archive.getByText(/reported tokens/).waitFor();
  assert(!JSON.stringify(await page.evaluate(()=>localStorage.getItem("studio.chats.v1.desktop"))).includes("never-index"));
  await archive.getByRole("button",{name:"Back to conversations"}).click();
  await archive.getByRole("button",{name:"Clear history"}).click();
  await archive.getByRole("button",{name:"Delete all chats"}).click();
  assert.equal(await page.evaluate(()=>localStorage.getItem("studio.chats.v1.desktop")),null);
  await archive.getByRole("button",{name:"Close history"}).click();
  console.log("PASS scoped 2 s drive, approval, mismatch, blur, summary, archive, usage and redaction");
  // Synthetic boxes over the existing camera fixture, never a real driver.
  await page.route("**/vision/person-worker.js",r=>r.fulfill({contentType:"application/javascript",body:
    "self.onmessage=({data})=>{data.close();postMessage({people:[{x:.4,y:.2,w:.2,h:.4,score:.9}]})};postMessage({ready:true})"}));
  await page.evaluate(()=>{window.__workspaceTest.personFixture=true;});
  const atPreview=(await agentDrives()).length;
  await draft.fill("Turn left until you see me, then can you follow me");
  await page.getByRole("button",{name:"Send message",exact:true}).click();
  const follow=page.getByRole("region",{name:"Follow a person"});
  await follow.getByRole("button",{name:"Select person 1"}).click();
  const held=follow.getByRole("button",{name:"Hold to follow"});
  await held.hover();
  assert.equal((await agentDrives()).length,atPreview);
  await page.mouse.down();
  await page.waitForFunction(()=>window.__workspaceTest.calls.some(c=>c.args?.body?.name==="drive_robot" && c.args.body.arguments.speed===.3));
  await page.evaluate(()=>{window.__workspaceTest.obstacle=true;});
  await follow.getByText("Too close · Stopped").waitFor();
  const halted=(await agentDrives()).length;
  await page.evaluate(()=>{window.__workspaceTest.obstacle=false;});
  await page.waitForTimeout(500);
  assert.equal((await agentDrives()).length,halted,"No restart after obstacle");
  await page.mouse.up();
  await follow.getByRole("button",{name:"Select person 1"}).click();
  await held.hover();await page.mouse.down();
  await page.evaluate(()=>{window.__workspaceTest.frozen=true;});
  await follow.getByText("Waiting for fresh camera and LiDAR",{exact:true}).first().waitFor();
  await page.mouse.up();
  assert.equal(await follow.getByRole("button",{name:"Select person 1"}).count(),0);
  await follow.getByRole("button",{name:"Close follow"}).click();
  await page.evaluate(()=>{window.__workspaceTest.personFixture=false;});
  console.log("PASS follow preview, explicit selection and hold, obstacle stop without resuming");
  const askVision=async text=>{
    await draft.fill(text);
    await page.getByRole('button',{name:'Send message',exact:true}).click();
  };
  const photos=()=>page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.action==="chat" && c.args.body.studioContext?.image && !c.args.body.studioContext.voiceImageOnly).length);
  const reviewImage=page.getByRole("region",{name:"Camera permission"});
  await draft.fill("What do you see?");
  await reviewImage.waitFor({timeout:2500});
  assert.equal(await photos(),0);
  await reviewImage.getByRole("button",{name:"Cancel"}).click();
  assert.equal(await photos(),0);
  await page.evaluate(()=>{window.__workspaceTest.staleCamera="wrist_right";});
  await askVision("Show all five cameras");
  await reviewImage.getByRole("button",{name:"Allow this session"}).click();
  await page.getByText("Vision fixture all missing wrist_right",{exact:true}).waitFor({timeout:6000});
  await askVision("Describe the front left camera");
  await page.getByText("Vision fixture front_left missing",{exact:true}).waitFor({timeout:6000});
  assert.equal(await photos(),2);
  assert(!JSON.stringify(await page.evaluate(()=>localStorage.getItem("studio.chats.v1.desktop"))).includes("/9j/"));
  await page.getByRole("button",{name:"Tools",exact:true}).click();
  await page.getByRole("button",{name:"Stop sharing images"}).click();
  await askVision("Describe the left wrist camera");
  await reviewImage.getByRole("button",{name:"Cancel"}).click();
  assert.equal(await photos(),2);
  console.log("PASS camera consent, session reuse, stale omission and revocation");
  const audioOffset=await page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.action==="audio").length);
  const audioCalls=()=>page.evaluate(offset=>window.__workspaceTest.calls.filter(c=>c.args?.action==="audio").slice(offset).map(c=>c.args.body),audioOffset);
  const modelCount=()=>page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.args?.action==="chat").length);
  const initialTurns=await modelCount();
  const approval=page.getByRole("group",{name:"Review Studio action"});
  await askVision('Say: "Hello World! I\'m Sourccey"');
  await approval.getByText("Say “Hello World! I'm Sourccey”",{exact:true}).waitFor({timeout:3000});
  assert.equal(await approval.getByRole("button",{name:"Allow this session"}).count(),1);
  await approval.getByRole("button",{name:"Cancel"}).click();
  assert.deepEqual(await audioCalls(),[]);
  await askVision('Say: "Hello World! I\'m Sourccey"');
  await approval.getByRole("button",{name:"Allow once"}).click();
  await page.getByText("Robot confirmed playback.",{exact:true}).waitFor({timeout:3000});
  assert.equal((await audioCalls()).length,1);
  assert.equal((await audioCalls())[0].text,"Hello World! I'm Source-ee");
  await askVision("Check microphone level");
  await approval.getByText("Check microphone level for 1 second",{exact:true}).waitFor({timeout:3000});
  assert.equal((await audioCalls()).length,1);
  await approval.getByRole("button",{name:"Allow once"}).click();
  await page.getByText("Microphone level · -22 dBFS",{exact:true}).waitFor({timeout:3000});
  await askVision("Audio status");
  await page.getByText(/Speaker unknown · Microphone unknown/).waitFor({timeout:3000});
  await askVision("List robot devices");
  await page.getByText(/\/ 22 connected/).last().waitFor({timeout:3000});
  assert.equal(await modelCount(),initialTurns);
  assert.equal((await audioCalls()).length,2);
  await askVision("Greet the group");
  await approval.getByText("Say “Welcome everyone!”",{exact:true}).waitFor({timeout:3000});
  await approval.getByRole("button",{name:"Cancel"}).click();
  assert.equal((await audioCalls()).length,2);
  console.log("PASS device inventory, exact speech, model proposal, cancel, mic level, passive audio status");
  const grantButton=approval.getByRole("button",{name:"Allow this session"});
  const permissions=page.getByRole("region",{name:"Session permissions"});
  const openPermissions=async()=>{
    await page.getByRole("button",{name:"Tools",exact:true}).click();
    await page.getByRole("button",{name:/^Permissions/}).click();
    await permissions.waitFor({timeout:2500});
  };
  const submitted=async n=>page.waitForFunction(expected=>window.__workspaceTest.calls.filter(c=>c.args?.action==="audio").length===expected,audioOffset+n,{timeout:2500});
  await askVision("Say: One");
  await grantButton.click();
  await submitted(3);
  await askVision("Say: Two");
  await submitted(4);
  assert.equal((await audioCalls()).at(-1).text,"Two");
  await askVision("Greet the group");
  await submitted(5);
  assert.equal((await audioCalls()).at(-1).text,"Welcome everyone!");
  await askVision("Check microphone level");
  await grantButton.click();
  await submitted(6);
  await askVision("Check microphone level");
  await submitted(7);
  // A proposal unrelated to what the user asked must still prompt.
  await askVision("Read the battery");
  await approval.getByRole("button",{name:"Cancel"}).click();
  assert.equal((await audioCalls()).length,7);
  await openPermissions();
  assert(await permissions.getByRole("switch",{name:"Speaker",exact:true}).isChecked());
  assert(await permissions.getByRole("switch",{name:"Microphone level",exact:true}).isChecked());
  assert(!await permissions.getByRole("switch",{name:"Timed drives"}).isChecked());
  await permissions.getByRole("switch",{name:"Speaker",exact:true}).uncheck();
  await permissions.getByRole("checkbox",{name:"Chat · All front cameras",exact:true}).check();
  assert(await permissions.getByRole("checkbox",{name:"Chat · Front right"}).isChecked());
  assert(!await permissions.getByRole("checkbox",{name:"Voice · Front right"}).isChecked());
  await page.keyboard.press("Escape");
  await askVision("Say: Three");
  await approval.getByRole("button",{name:"Cancel"}).click();
  assert.equal((await audioCalls()).length,7);
  await askVision("Describe the front right camera");
  await page.getByText("Vision fixture front_right missing",{exact:true}).waitFor({timeout:3000});
  await askVision("Show all cameras");
  await reviewImage.getByRole("button",{name:"Cancel"}).click();
  await askVision("Describe the left wrist camera");
  await reviewImage.getByRole("button",{name:"Allow once"}).click();
  await page.getByText("Vision fixture wrist_left missing",{exact:true}).waitFor({timeout:3000});
  await askVision("Describe the left wrist camera");
  await reviewImage.getByRole("button",{name:"Cancel"}).click();
  await openPermissions();
  await permissions.getByRole("button",{name:"Reset all permissions"}).click();
  assert(!await permissions.getByRole("switch",{name:"Microphone level"}).isChecked());
  await page.keyboard.press("Escape");
  await askVision("Describe the front right camera");
  await reviewImage.getByRole("button",{name:"Cancel"}).click();
  await askVision("Say: Tool toggle");
  await grantButton.click();
  await submitted(8);
  await page.getByRole("button",{name:"Tools",exact:true}).click();
  const master=page.getByRole("switch",{name:"Robot tools",exact:true});
  await master.uncheck();
  await page.getByText("Telemetry sharing off",{exact:true}).waitFor({timeout:2500});
  await master.check();
  await page.keyboard.press("Escape");
  await askVision("Say: Four");
  await grantButton.click();
  await submitted(9);
  await page.evaluate(()=>{window.__workspaceTest.epoch="new-permission-scope";});
  await page.locator(".permission-dot").waitFor({state:"detached",timeout:5000});
  await askVision("Say: Five");
  await approval.getByRole("button",{name:"Cancel"}).click();
  assert.equal((await audioCalls()).length,9);
  await askVision("Tell me your battery percentage out loud.");
  await approval.getByRole("button",{name:"Allow once"}).click({timeout:4000});
  await submitted(10);
  assert.equal((await audioCalls()).at(-1).text,"My battery is at 75 percent.");
  await approval.waitFor({state:"detached"});
  console.log("PASS scoped speaker, mic, unmatched request, camera groups, once, reset and reconnect");
  await draft.fill('Make a power dashboard tab');
  await page.getByRole('button', {name:'Send message'}).click();
  await robot.locator('.studio-tab').getByText('75%').waitFor({timeout:6000});
  await robot.getByRole('button',{name:'Close agent tab'}).click();
  await draft.fill('Hello');
  await page.getByRole('button',{name:'Vulcan Studio home'}).click();
  await page.getByRole('region',{name:'Robot discovery',exact:true}).waitFor();
  assert.equal(await draft.inputValue(),'Hello');
  await page.getByRole('combobox',{name:'Chat model'}).waitFor();
  await page.screenshot({path:join(tmpdir(),'discovery-with-agent.png')});
  await page.evaluate(()=>{
    const v={kind:'route',visualId:'chat-route',robotId:'lan-test',createdAt:Date.now(),ageSeconds:0,expiresAfterSeconds:6,evidenceAgeSeconds:.1,evidenceAgeBasis:'acquisition',previewOnly:true,coordinateFrame:'map',revision:2,goal:[1,2],pose:{x:0,y:0},path:[[0,0],[1,2]],robotAssociation:'verified',note:'Synthetic chat route'};
    window.__workspaceTest.visuals=[v];window.__workspaceTest.chatVisual=v;
  });
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByText('Hello from the test model.', { exact: true }).waitFor();
  await page.locator('.tool-trace > summary').filter({hasText:'preview_harness_route'}).click();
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
  await page.addInitScript(()=>document.addEventListener("DOMContentLoaded",()=>{window.__workspaceTest.hasRobot=true;}));
  await page.reload();
  await page.getByRole("button",{name:/Show robot details|Hide robot details/}).waitFor();
  assert.equal((await manualCalls()).length,0);
  console.log("PASS same-tab rediscovery without motion");
  await page.setViewportSize({width:1280,height:820});
  await page.addInitScript(()=>document.addEventListener("DOMContentLoaded",()=>{window.__workspaceTest.connected=true;}));
  await page.reload();
  await page.getByRole("button",{name:/Show robot details|Hide robot details/}).waitFor();
  await checkPanel();
  await voiceSwitch.check();
  await armSwitch.check();
  await voiceLimit.selectOption("15");
  await panelAccess.getByRole("checkbox",{name:"Voice · Front bottom"}).check();
  await panelAccess.getByRole("switch",{name:"Speaker",exact:true}).check();
  await savedPermissions.check();
  // An older installation may have persisted the now-retired switch.
  await page.evaluate(()=>{
    const key=Object.keys(localStorage).find(k=>k.startsWith("studio.permissions.v1.")&&JSON.parse(localStorage.getItem(k)).voiceSeconds===15);
    const saved=JSON.parse(localStorage.getItem(key));
    saved.voice.push("background_voice_motion");
    localStorage.setItem(key,JSON.stringify(saved));
  });
  await page.reload();
  await page.getByRole("button",{name:/Show robot details|Hide robot details/}).waitFor();
  await checkPanel();
  assert(await savedPermissions.isChecked());
  assert(await armSwitch.isChecked());
  assert.equal(await backgroundSwitch.count(),0);
  assert.equal(await voiceLimit.inputValue(),"15");
  assert(await panelAccess.getByRole("checkbox",{name:"Voice · Front bottom"}).isChecked());
  assert(await panelAccess.getByRole("switch",{name:"Speaker",exact:true}).isChecked());
  assert(!(await panelAccess.getByRole("switch",{name:"Timed drives"}).isChecked()));
  assert(!(await panelAccess.getByRole("checkbox",{name:"Chat · Front bottom"}).isChecked()));
  assert.equal(await page.evaluate(()=>window.__workspaceTest.calls.filter(c=>c.command==="voice_input"||c.args?.body?.name==="drive_robot").length),0);
  await panelAccess.getByRole("button",{name:"Reset all permissions"}).click();
  assert.deepEqual(errors,[]);
  console.log("PASS permission reload, separate channels, no automatic mic or movement");
  await page.keyboard.press("Escape");
  await page.evaluate(()=>{window.__workspaceTest.whisper=true;});
  {
  await page.evaluate(()=>{window.__workspaceTest.fleetTest=true;});
  const navFleet=page.getByRole("button",{name:"Fleets",exact:true});
  const showFleet=async()=>{
    if(!(await navFleet.isVisible()))await page.getByRole("button",{name:"Open navigation",exact:true}).click();
    if(await navFleet.getAttribute("aria-expanded")==="false")await navFleet.click();
    await page.locator("#workspace-navigation").getByRole("button",{name:"New fleet",exact:true}).click({timeout:3500});
  };
  await showFleet();
  const fleets=page.getByRole("dialog",{name:"Fleets"});
  await fleets.getByRole("button",{name:"Discover",exact:true}).click();
  await fleets.getByLabel("Fleet name").fill("Alpha");
  await fleets.getByRole("checkbox",{name:/1\.20/}).check({timeout:4000});
  await fleets.getByRole("checkbox",{name:/1\.21/}).check({timeout:4000});
  await fleets.getByRole("button",{name:"Save fleet"}).click();
  assert(await fleets.getByRole("button",{name:"Move fleet"}).isDisabled());
  await fleets.getByRole("button",{name:"Connect fleet"}).click();
  await fleets.getByText(/All members connected/).waitFor({timeout:6000});
  const beforeFleet=(await voiceDrives()).length;
  await fleets.getByRole("button",{name:"Move fleet"}).click();
  await fleets.getByText(/timed move ended for 2/).waitFor({timeout:5000});
  const both=(await voiceDrives()).slice(beforeFleet);
  assert.deepEqual([...new Set(both.map(d=>d.robot_id))].sort(),["lan-test","lan-two"]);
  assert(both.every(d=>d.direction==="turn_left"&&d.speed===.3&&d.duration_ms<=320));
  assert.equal(new Set(both.map(d=>d.controller_id)).size,2);
  await fleets.getByRole("button",{name:"Stop fleet",exact:true}).click();
  await fleets.getByText(/Stop sent to all 2/).waitFor({timeout:3000});
  await fleets.getByRole("button",{name:"Close fleets"}).click();
  console.log("PASS fleet creation, connection, simultaneous manual move and stop");
  const sideNav=page.locator("#workspace-navigation");
  if(!await sideNav.isVisible())await page.getByRole("button",{name:"Open navigation",exact:true}).click();
  const membersToggle=sideNav.getByRole("button",{name:"Members of Alpha"});
  await membersToggle.click();
  assert.equal(await sideNav.getByRole("listitem").count(),2);
  await navFleet.click();
  assert(!(await membersToggle.isVisible()));
  await navFleet.press("Enter");
  await sideNav.getByRole("button",{name:"Open fleet Alpha"}).click();
  assert.equal(await fleets.getByLabel("Fleet name").inputValue(),"Alpha");
  await fleets.getByRole("button",{name:"Close fleets"}).click();
  await membersToggle.click();
  console.log("PASS sidebar fleet list, member disclosure and keyboard navigation");
  const allowVoice=async()=>{
    await page.getByRole("button",{name:"Tools",exact:true}).click();
    await page.getByRole("button",{name:/^Permissions/}).click();
    const perms=page.getByRole("region",{name:"Session permissions"});
    await perms.getByRole("switch",{name:"Voice movement",exact:true}).check();
    await perms.getByRole("switch",{name:"Remember permissions on this PC"}).check();
    await page.keyboard.press("Escape");
  };
  const robotRow=page.getByRole("button",{name:/Sourccey.*1\.20/}).first();
  const switchBack=async()=>{
    if(!(await robotRow.isVisible()))await page.getByRole("button",{name:"Open navigation",exact:true}).click();
    await robotRow.click();
    await page.waitForTimeout(600);
  };
  await switchBack();
  await allowVoice();
  await page.getByRole("button",{name:"Voice mode"}).click();
  await page.getByRole("region",{name:"Voice mode selection"}).getByRole("button",{name:/Conversation/}).click();
  const micPanel=page.getByRole("region",{name:"Voice input"});
  const beginVoice=async()=>{
    await page.getByRole("button",{name:"Start conversation",exact:true}).click();
    await micPanel.getByText(/^Listening ·/).waitFor({timeout:5000});
    await page.waitForTimeout(500);
  };
  const sayFleet=async()=>page.evaluate(()=>window.__workspaceTest.voiceResolve({text:"Fleet Alpha, turn right for one second."}));
  await beginVoice();
  const prior=(await voiceDrives()).length;
  await sayFleet();
  await micPanel.getByText(/Allow and remember Voice movement/).waitFor({timeout:5000});
  assert.equal((await voiceDrives()).length,prior);
  await micPanel.getByRole("button",{name:"Stop conversation"}).click();
  const rowTwo=page.getByRole("button",{name:/Sourccey.*1\.21/}).first();
  if(!(await rowTwo.isVisible()))await page.getByRole("button",{name:"Open navigation",exact:true}).click();
  await rowTwo.click();
  await page.waitForTimeout(600);
  await allowVoice();
  await switchBack();
  await beginVoice();
  await sayFleet();
  await micPanel.getByRole("button",{name:"Stop fleet move"}).waitFor({timeout:3500});
  await micPanel.getByText(/^Listening ·/).waitFor({timeout:6000});
  const spokenDrives=(await voiceDrives()).slice(prior);
  assert.deepEqual([...new Set(spokenDrives.map(d=>d.robot_id))].sort(),["lan-test","lan-two"]);
  assert(spokenDrives.every(d=>d.direction==="turn_right"&&d.speed===.3));
  await micPanel.getByRole("button",{name:"Stop conversation"}).click();
  console.log("PASS voice fleet command needs both grants, then drives both robots");
  {
    await page.evaluate(()=>{
      const sim=window.__workspaceTest.sim;
      sim.pose={};sim.frame=1;sim.on=true;sim.trackJog=true;
      for(const [key,motor] of Object.entries(sim.axes)){
        const position=key.includes("shoulder_lift")?-10:key.includes("gripper")?20:1.5;
        sim.pose[key]=key.includes("shoulder_lift")?-100:0;
        Object.assign(motor,{position,goal:position,speed:0,deadline:0});
        sim.feedback[key]=position;
      }
      window.dispatchEvent(new Event("online"));
    });
    const armDraft=page.getByRole("textbox",{name:"Message your robot"});
    const typed=async text=>{
      await armDraft.fill(text);
      await page.getByRole("button",{name:"Send message",exact:true}).click();
    };
    const typedReview=page.getByRole("group",{name:"Review arm move"});
    const typedTrace=()=>page.evaluate(()=>window.__workspaceTest.sim.trace);
    const prev=(await typedTrace()).length;
    await typed("Can you lift your arm");
    await page.getByText(/Which arm should I raise, left, right, or both/).first().waitFor({timeout:3000});
    await typed("lets lift your right arm a few units you decide");
    await typedReview.getByText("Raise right arm by 3 units",{exact:true}).waitFor({timeout:3500});
    await typed("Did you lift your arm?");
    await page.getByText(/No. The arm request is waiting for approval/).first().waitFor({timeout:3000});
    assert.equal((await typedTrace()).length,prev);
    await page.waitForFunction(async()=>{
      const state=await window.__workspaceTest.command({robot_id:"lan-test",action:"inspect"});
      return state.arms?.canReset && state.positions["right_shoulder_lift.pos"]===-10;
    },null,{timeout:6000});
    await typedReview.getByRole("button",{name:"Allow once"}).click();
    const result=page.getByText(/Right arm raised by 3 units\. Shoulder reading changed from -10 to -7\./);
    await result.first().waitFor({timeout:6500});
    const steps=(await typedTrace()).slice(prev);
    assert(steps.length>1);
    assert.deepEqual([...new Set(steps.map(m=>m.key))],["right_shoulder_lift.pos"]);
    assert.equal(await page.evaluate(()=>window.__workspaceTest.sim.feedback["right_shoulder_lift.pos"]),-7);
    await typed("Did you lift your arm?");
    await result.nth(1).waitFor({timeout:2500});
    assert.equal((await typedTrace()).length,prev+steps.length);
    console.log("PASS typed right-arm lift, explicit approval and verified -10 to -7 feedback, no replay");
    await typed("Can you lift your arm a tiny bit?");
    await typed("Right");
    await typedReview.getByText("Raise right arm by 2 units",{exact:true}).waitFor({timeout:3500});
    await typedReview.getByRole("button",{name:"Cancel"}).click();
    assert.equal((await typedTrace()).length,prev+steps.length);
    await typed("Read the shoulder fixture");
    await page.getByText(/The right shoulder lift reads -7 normalized units/).first().waitFor({timeout:4500});
    assert.equal((await typedTrace()).length,prev+steps.length);
    await page.evaluate(()=>{window.__workspaceTest.sim.reject=true;});
    await typed("Raise the right arm two units");
    await typedReview.waitFor({timeout:3000});
    await typed("execute arm");
    await page.getByText(/robot rejected a command and stopped/i).last().waitFor({timeout:4500});
    await typed("Did you lift your arm?");
    await page.getByText(/robot rejected a command and stopped/i).last().waitFor({timeout:3000});
    assert.equal((await typedTrace()).length,prev+steps.length);
    await page.evaluate(()=>{window.__workspaceTest.sim.reject=false;});
    console.log("PASS typed clarification, cancel, read-only device answer, rejected move and follow-up");
  }

  }
  assert.deepEqual(errors,[]);
} catch(error) { console.error('Browser errors:',errors,await page.evaluate(()=>({calls:window.__workspaceTest.calls.filter(c=>c.args.area==='camera').map(c=>c.args.action).slice(-10),error:document.querySelector('.camera-operator [role=alert]')?.textContent,focus:document.hasFocus(),cam:window.__workspaceTest.camera}))); await page.screenshot({path:join(tmpdir(), 'sourccey-robot-test-failure.png')}); throw error; } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

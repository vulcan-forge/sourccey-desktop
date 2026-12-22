import {invoke} from "@tauri-apps/api/core";

// A minimized WebView may throttle JS timers to one second. A native wait
// never moves a motor. The renderer must still validate the live request
// and renew the short host lease on time after every wakeup.
export async function motionWait(ms:number){
  const unlocked=await invoke<boolean>("voice_input",{action:"motion_wait",body:{ms:Math.ceil(ms)}});
  if(!unlocked)throw Error("Session locked");
}

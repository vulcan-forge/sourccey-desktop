import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

test("Studio CLI uses the scoped catalog and never retries or redirects a command", async t=>{
  const requests=[];
  const server=createServer(async (req,res)=>{
    let body="";
    for await (const chunk of req) body+=chunk;
    requests.push({path:req.url,auth:req.headers.authorization,body:body?JSON.parse(body):null});
    if (body.includes("redirect")) { res.writeHead(307,{location:"/other"}); return res.end(); }
    res.end(JSON.stringify(body?{status:"ok"}:{tools:[{name:"studio_controls"}]}));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const env={...process.env,VULCAN_MCP_URL:"http://127.0.0.1:"+server.address().port+"/mcp",
    VULCAN_AGENT_TOKEN_FILE:"",VULCAN_AGENT_TOKEN:"fixture"};
  const run=(...args)=>promisify(execFile)(process.execPath,[fileURLToPath(new URL("./studio.mjs",import.meta.url)),...args],{env});
  assert.deepEqual(JSON.parse((await run("list")).stdout),["studio_controls"]);
  assert.equal(requests[0].path,"/api/v1/tools");
  await run("ui","012","preview","joint=wrist_flex","side=left","target=-25");
  assert.deepEqual(requests[1],{path:"/api/v1/tools/call",auth:"Bearer fixture",
    body:{name:"studio_controls",arguments:{robot_id:"012",action:"preview",side:"left",joint:"wrist_flex",target:-25}}});
  await assert.rejects(run("ui","012","inspect","action=target"));
  await assert.rejects(run("call","redirect"));
  assert.equal(requests.length,3);
});

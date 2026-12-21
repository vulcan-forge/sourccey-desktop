#!/usr/bin/env node
import { readFile } from "node:fs/promises";

const usage = `Set VULCAN_MCP_URL and VULCAN_AGENT_TOKEN_FILE for the intended workspace.
node scripts/studio.mjs list
node scripts/studio.mjs describe TOOL
node scripts/studio.mjs call TOOL [field=value ... | -]
node scripts/studio.mjs ui ROBOT_ID ACTION [field=value ... | -]
Use - for a JSON object from stdin. No automatic retries.`;

async function main() {
  const [op, ...rest] = process.argv.slice(2);
  if (!op || op === "--help") return console.log(usage);
  if (!["list","call","describe","ui"].includes(op)) throw Error(usage);
  const address = process.env.VULCAN_MCP_URL;
  if (!address) throw Error(usage);
  const url = new URL(address);
  const local = ["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if (url.pathname !== "/mcp" || url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && local)))
    throw Error("Use a trusted HTTPS or loopback /mcp address.");
  if (url.protocol === "https:" && process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
    throw Error("Enable TLS certificate verification before connecting.");
  const token = process.env.VULCAN_AGENT_TOKEN_FILE
    ? (await readFile(process.env.VULCAN_AGENT_TOKEN_FILE, "utf8")).trim()
    : process.env.VULCAN_AGENT_TOKEN;
  if (!token) throw Error(usage);
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const call = op === "call" || op === "ui";
  const name = op === "ui" ? "studio_controls" : rest.shift();
  if ((op !== "list" && !name) || (!call && rest.length) || (op === "list" && name)) throw Error(usage);
  const args = Object.create(null);
  if (op === "ui") {
    args.robot_id = rest.shift();
    args.action = rest.shift();
    if (!args.robot_id || !args.action) throw Error(usage);
  }
  function add(key,value) {
    if (!/^[a-zA-Z][\w]*$/.test(key) || Object.hasOwn(args,key)) throw Error("Invalid or duplicate field");
    args[key] = value;
  }
  if (rest.length === 1 && rest[0] === "-") {
    let input = "";
    for await (const part of process.stdin.setEncoding("utf8")) {
      input += part;
      if (input.length > 16384) throw Error("Input too large");
    }
    const data = JSON.parse(input);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error(usage);
    for (const [key,value] of Object.entries(data)) add(key,value);
  } else for (const field of rest) {
    const i = field.indexOf("=");
    if (i < 1) throw Error(usage);
    const key = field.slice(0,i), value = field.slice(i+1);
    let parsed = value;
    if (!key.endsWith("_id")) {
      try { parsed = JSON.parse(value); } catch { /* plain string */ }
    }
    add(key,parsed);
  }
  url.pathname = "/api/v1/tools" + (call ? "/call" : "");
  const response = await fetch(url, {headers, method:call?"POST":"GET", redirect:"error",
    signal:AbortSignal.timeout(30000),
    body:call?JSON.stringify({name,arguments:args}):undefined});
  const result = await response.json();
  if (!response.ok) throw Error(result.error || result.message || "HTTP " + response.status);
  const output = call ? result : op==="list" ? result.tools.map(t=>t.name) : result.tools.find(t=>t.name===name);
  if (output === undefined) throw Error("Tool unavailable for this workspace or token.");
  console.log(JSON.stringify(output,null,2));
}
main().catch(error=>{
  console.error(error.message);
  process.exitCode = 1;
});

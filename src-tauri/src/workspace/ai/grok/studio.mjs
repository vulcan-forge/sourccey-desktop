import { Agent, Cursor, tempFs } from "@cursor/sdk";

// Only the SDK handles the login response and its credential store.
async function main(action) {
  if (action === "login") await Cursor.auth.login({ apiKeyName: "Vulcan Studio" });
  const auth = await Cursor.auth.status();
  if (auth.status !== "logged-in" ||
      (auth.apiKeyExpiresAtMs && auth.apiKeyExpiresAtMs <= Date.now())) return 1;
  if (action === "probe" || action === "login") return 0;
  if (action !== "chat") return 2;
  const agent = await Agent.create({
    tools: [],
    local: { fs: tempFs(), settingSources: [] },
  });
  try {
    const run = await agent.send(await Bun.stdin.text());
    const reply = await run.wait();
    if (reply.status !== "finished" || !reply.result) return 2;
    await Bun.write(Bun.stdout, reply.result);
    return 0;
  } finally {
    await agent.close();
  }
}
process.exit(await main(process.argv[2]).catch(() => 2));

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const load = (source) => import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

// The installer must also run from stdin. Load its generator without starting setup.
const installer = await readFile(new URL("./bifrost-setup.mjs", import.meta.url), "utf8");
assert.match(installer, /await main\(\);\s*$/);
const { args, opencodePluginSource } = await load(
  installer.replace(/await main\(\);\s*$/, 'export { args, opencodePluginSource };'),
);

async function setup(auth, responses) {
  args.auth = auth;
  const source = opencodePluginSource();
  const childProcess = 'import { execFile } from "node:child_process";';
  assert.ok(source.includes(childProcess));
  const { default: plugin, replies, clock } = await load(source.replace(childProcess, `
    export const replies = ${JSON.stringify(responses)};
    export const clock = { now: 1000000 };
    const Date = { now: () => clock.now };
    function setInterval(fn) { clock.tick = fn; return {}; }
    function execFile(command, args, options, callback) {
      queueMicrotask(() => callback(null, replies.shift()));
    }
  `));
  let hook, transform;
  let reloads = 0;
  await plugin.setup({
    session: { hook: (_, handler) => { hook = handler; } },
    mcp: { transform(fn) { transform = fn; }, reload() { reloads++; } },
  });
  async function request(url = "https://bifrost.n8n.cloud/v1/models") {
    const event = { request: new Request(url) };
    await hook(event);
    return event.request.headers.get("authorization");
  }

  function connect() {
    const servers = new Map([["gateway", { url: "https://bifrost.n8n.cloud/mcp" }]]);
    transform({ list: () => [...servers], set: (name, server) => servers.set(name, server) });
    return servers.get("gateway").headers?.authorization;
  }
  return { request, replies, clock, connect, reloads: () => reloads };
}

test("OpenCode checks SSO on each request and recovers after a failed check", async () => {
  const { request, replies } = await setup("oauth", ["initial", "current", "", "recovered"]);
  assert.equal(await request("https://example.org"), null);
  assert.deepEqual(await Promise.all([request(), request()]), ["Bearer current", "Bearer current"]);
  await assert.rejects(request(), /Bifrost credential/);
  assert.equal(await request(), "Bearer recovered");
  assert.equal(replies.length, 0);
});

test("OpenCode keeps the virtual key during a Keychain failure and retries after 30 seconds", async () => {
  const { request, clock } = await setup("key", ["first", "", "second"]);
  clock.now += 300000;
  assert.equal(await request(), "Bearer first");
  assert.equal(await request(), "Bearer first");
  clock.now += 30000;
  assert.equal(await request(), "Bearer second");
});

test("MCP reconnects when the same SSO token returns after a connection without credentials", async () => {
  const { request, connect, clock, reloads } = await setup("oauth", ["same", "", "same"]);
  assert.equal(connect(), "Bearer same");
  await assert.rejects(request(), /Bifrost credential/);
  assert.equal(connect(), undefined);
  clock.now += 60000;
  await clock.tick();
  assert.equal(reloads(), 1);
  assert.equal(connect(), "Bearer same");
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const load = (source) => import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

// The installer must also run from stdin. Load its generator without starting setup.
const installer = await readFile(new URL("./bifrost-setup.mjs", import.meta.url), "utf8");
assert.match(installer, /await main\(\);\s*$/);
const { opencodePluginSource } = await load(
  installer.replace(/await main\(\);\s*$/, 'args.auth = "oauth"; export { opencodePluginSource };'),
);

test("OpenCode checks SSO on each request and recovers after a failed check", async () => {
  const source = opencodePluginSource();
  const childProcess = 'import { execFile } from "node:child_process";';
  assert.ok(source.includes(childProcess));
  const { default: plugin, replies } = await load(source.replace(childProcess, `
    export const replies = ["initial", "current", "", "recovered"];
    function execFile(command, args, options, callback) {
      queueMicrotask(() => callback(null, replies.shift()));
    }
  `));
  let hook;
  await plugin.setup({
    session: { hook: (_, handler) => { hook = handler; } },
    mcp: { transform() {} },
  });
  async function request(url = "https://bifrost.n8n.cloud/v1/models") {
    const event = { request: new Request(url) };
    await hook(event);
    return event.request.headers.get("authorization");
  }

  assert.equal(await request("https://example.org"), null);
  assert.deepEqual(await Promise.all([request(), request()]), ["Bearer current", "Bearer current"]);
  await assert.rejects(request(), /Bifrost credential/);
  assert.equal(await request(), "Bearer recovered");
  assert.equal(replies.length, 0);
});

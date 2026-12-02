#!/usr/bin/env node
// Configure local coding agents to use the n8n Bifrost gateway (macOS).
// Usage: bifrost-setup.mjs [--auth oauth|key] [--dry-run]
//    or: curl -fsSL <raw URL> | node --input-type=module - [--auth oauth|key] [--dry-run]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const USAGE = `Usage: bifrost-setup.mjs [--auth oauth|key] [--dry-run]
   or: curl -fsSL <raw URL> | node --input-type=module - [--auth oauth|key] [--dry-run]

  --auth oauth   SSO login with the Bifrost CLI (recommended)
  --auth key     Virtual key in the macOS Keychain, for machines without browser sign-in
  --dry-run      Show the proposed changes only`;

const BASE_URL = "https://bifrost.n8n.cloud";
const KEYCHAIN_SERVICE = "bifrost-vk";
const DEFAULT_CONTEXT = "n8n";
const MARK_BEGIN = "# >>> bifrost-setup >>>";
const MARK_END = "# <<< bifrost-setup <<<";
// First Claude Code release with tool search on by default behind a gateway.
const CLAUDE_TOOL_SEARCH_DEFAULT = [2, 1, 304];
// Re-run credential helpers every 15 minutes, as Bifrost recommends.
const HELPER_TTL_MS = 900000;
const MCP_BLURB = "read-only tools for the internal n8n instance";
const HOME = os.homedir();
const BIFROST_CLI_PATH = path.join(HOME, ".bifrost/bin/bifrost");
const BIFROST_CLI_INSTALL = ["npx", "-y", "@maximhq/bifrost-cli"];
const BIFROST_CLI_LATEST_URL = "https://downloads.getmaxim.ai/bifrost-cli/latest/version.txt";
const CLAUDE_DESKTOP_GUIDE =
  "https://app.notion.com/p/n8n/bifrost-setup-a2e5b6e0c94f83adacc60110fc010174#3fb5b6e0c94f807e8e9bc51a9cced360";
const MODELS_DEV_URL = "https://models.dev/api.json";
const OPENCODE_UPSTREAMS = ["openai", "anthropic"];

const OPENCODE_MODEL = "bifrost/openai/gpt-6.1-sol";
const OPENCODE_SMALL_MODEL = "bifrost/openai/gpt-5.4-mini";
// Used only when the live model list cannot be fetched.
const OPENCODE_MODELS = {
  "openai/gpt-6.1-sol": { name: "GPT-6.1 Sol", limit: { context: 1050000, output: 128000 } },
  "openai/gpt-5.5": { name: "GPT-5.5", limit: { context: 400000, output: 128000 } },
  "openai/gpt-5.4-mini": { name: "GPT-5.4 Mini", limit: { context: 400000, output: 128000 } },
  "anthropic/claude-opus-5-5": { name: "Claude Opus 5.5", limit: { context: 1000000, output: 128000 } },
};
const CODEX_MODEL = "gpt-6.1-sol";
const OPENCODE_DIR = path.join(HOME, ".config/opencode");
// OpenCode loads each folder in plugins/ by itself.
const OPENCODE_PLUGIN_DIR = path.join(OPENCODE_DIR, "plugins/bifrost-auth");
// The plugin replaces this value on each request. Without the plugin, a set BIFROST_TOKEN still works.
const OPENCODE_KEY_FALLBACK = "{env:BIFROST_TOKEN}";
const CLAUDE_STATE = path.join(HOME, ".claude.json");
const PI_DIR = path.join(HOME, ".pi/agent");
const PI_MODEL = "openai/gpt-6.1-sol";
const VIRTUAL_KEYS_URL = `${BASE_URL}/workspace/governance/virtual-keys`;

const pad = (n) => String(n).padStart(2, "0");
const now = new Date();
const STAMP =
  `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
  `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const SECRET = /((?:sk|ck)-(?:bf|ant|or)-)[\w-]+/;
const SECRET_ALL = new RegExp(SECRET.source, "g");

const color = (code) => (fs.fstatSync(1).isCharacterDevice() ? code : "");
const [BOLD, DIM, RED, GREEN, YELLOW, RESET] = ["\x1b[1m", "\x1b[2m", "\x1b[31m", "\x1b[32m", "\x1b[33m", "\x1b[0m"].map(color);

const summary = [];
const args = { auth: null, dryRun: false, context: DEFAULT_CONTEXT };

// fs.writeSync keeps our output in order with the output of child processes.
const write = (text) => fs.writeSync(1, text);
const say = (msg = "") => write(`${msg}\n`);
const warn = (msg) => say(`${YELLOW}! ${msg}${RESET}`);
const section = (title) => say(`\n${BOLD}== ${title}${RESET}`);
const redact = (text) => text.replace(SECRET_ALL, "$1…");

function die(msg) {
  fs.writeSync(2, `${msg}\n`);
  process.exit(1);
}

const PIPED = /\[eval\d*\]$/.test(import.meta.url);
let promptFd = 0;

// With curl | node, stdin holds the script, so answers must come from the terminal device.
function openPromptInput() {
  if (!PIPED) return;
  try {
    promptFd = fs.openSync("/dev/tty", "r");
  } catch {
    if (!args.dryRun) die("No terminal is available for your answers. Run the command in a terminal, or add --dry-run.");
  }
}

// Reads one line from the prompt input without buffering ahead, so child processes still get their input.
function readLine() {
  const byte = Buffer.alloc(1);
  const bytes = [];
  for (;;) {
    let n;
    try {
      n = fs.readSync(promptFd, byte, 0, 1, null);
    } catch (e) {
      if (e.code === "EAGAIN") {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        continue;
      }
      if (e.code === "EOF") n = 0;
      else die(`Cannot read your answer (${e.code}). Run the script again in a terminal.`);
    }
    // End of input before any character is not an answer, so a closed stdin never confirms a change.
    if (n === 0 && !bytes.length) return null;
    if (n === 0 || byte[0] === 0x0a) break;
    bytes.push(byte[0]);
  }
  return Buffer.from(bytes).toString("utf8");
}

function input(prompt) {
  write(prompt);
  return readLine();
}

function ask(prompt, defaultYes = true) {
  if (args.dryRun) {
    say(`${DIM}(dry run: not applied)${RESET}`);
    return false;
  }
  const answer = input(`${prompt} ${defaultYes ? "[Y/n]" : "[y/N]"} `);
  if (answer === null) {
    say();
    return false;
  }
  const a = answer.trim().toLowerCase();
  return a === "" ? defaultYes : ["y", "yes"].includes(a);
}

function run(argv, { capture = false, check = false, env } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), {
    encoding: "utf8",
    // Claude Code crashes when its stdin is a /dev/tty descriptor; it needs no input here.
    stdio: capture ? ["ignore", "pipe", "pipe"] : [argv[0] === "claude" ? "ignore" : promptFd, "inherit", "inherit"],
    env: env ?? process.env,
  });
  const res = { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  if (check && res.code !== 0) die(`Command failed: ${shellJoin(argv)}\n${res.stderr.trim()}`);
  return res;
}

function which(cmd) {
  for (const dir of (process.env.PATH || "").split(":")) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

const shellQuote = (s) =>
  s === "" ? "''" : /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'"'"'`)}'`;
const shellJoin = (argv) => argv.map(shellQuote).join(" ");
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text || "");
  return m ? m.slice(1).map(Number) : null;
}
const versionText = (v) => `v${v.join(".")}`;
function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

async function getJson(url, token) {
  // Cloudflare in front of the gateway blocks some default user agents.
  const headers = { "User-Agent": "bifrost-setup", Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

const setDefault = (obj, key, value) => (Object.hasOwn(obj, key) ? obj[key] : (obj[key] = value));

function findBifrost() {
  return which("bifrost") || (fs.existsSync(BIFROST_CLI_PATH) ? BIFROST_CLI_PATH : null);
}

// Command that prints the current gateway credential to stdout.
function credentialCommand() {
  if (args.auth === "key") return ["/usr/bin/security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"];
  // Pin the context so a later 'bifrost context use' doesn't change the credential.
  return [findBifrost() || BIFROST_CLI_PATH, "--context", args.context, "auth", "print-token"];
}

// Shell command that prints the MCP auth headers as JSON.
function mcpHeadersCommand() {
  // /mcp takes a virtual key only as x-bf-vk, and an SSO token only as a Bearer token.
  const template = args.auth === "key" ? '{"x-bf-vk":"%s"}' : '{"Authorization":"Bearer %s"}';
  return `printf ${shellQuote(template)} "$(${shellJoin(credentialCommand())})"`;
}

// ---------- file changes ----------

const readText = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "");

function splitLines(text) {
  const lines = [];
  let i = 0;
  while (i < text.length) {
    const j = text.indexOf("\n", i);
    if (j < 0) {
      lines.push(text.slice(i));
      break;
    }
    lines.push(text.slice(i, j + 1));
    i = j + 1;
  }
  return lines;
}

function unifiedDiff(a, b, fromFile, toFile, context = 3) {
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) ops.push([" ", a[i++], i - 1, j++]);
    else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) ops.push(["-", a[i], i++, j]);
    else ops.push(["+", b[j], i, j++]);
  }
  const changed = ops.flatMap((op, k) => (op[0] === " " ? [] : [k]));
  if (!changed.length) return [];
  const range = (start, length) =>
    length === 1 ? `${start + 1}` : `${length ? start + 1 : start},${length}`;
  const out = [`--- ${fromFile}\n`, `+++ ${toFile}\n`];
  for (let k = 0; k < changed.length; k++) {
    const start = Math.max(0, changed[k] - context);
    let end = Math.min(ops.length, changed[k] + context + 1);
    while (k + 1 < changed.length && changed[k + 1] - context <= end)
      end = Math.min(ops.length, changed[++k] + context + 1);
    const hunk = ops.slice(start, end);
    const aLen = hunk.filter((op) => op[0] !== "+").length;
    const bLen = hunk.filter((op) => op[0] !== "-").length;
    out.push(`@@ -${range(ops[start][2], aLen)} +${range(ops[start][3], bLen)} @@\n`);
    for (const [tag, line] of hunk) out.push(tag + (line.endsWith("\n") ? line : `${line}\n`));
  }
  return out;
}

// Returns "unchanged", "applied", "skipped", or "dry-run".
function proposeFile(name, p, newText) {
  const oldText = readText(p);
  if (oldText === newText) {
    say(`${GREEN}✓ ${name}: already up to date${RESET}`);
    summary.push(`${name}: unchanged`);
    return "unchanged";
  }
  say(`Proposed change to ${p}:`);
  for (const line of unifiedDiff(splitLines(oldText), splitLines(newText), `${p} (current)`, `${p} (proposed)`)) {
    const c = line.startsWith("+") ? GREEN : line.startsWith("-") ? RED : "";
    write(`${c}${redact(line)}${RESET}`);
  }
  if (!ask(`Apply change to ${p}?`)) {
    summary.push(`${name}: skipped`);
    return args.dryRun ? "dry-run" : "skipped";
  }
  const existed = fs.existsSync(p);
  const mode = existed ? fs.statSync(p).mode & 0o777 : 0o600;
  if (existed) {
    const backup = `${p}.bak-${STAMP}`;
    fs.copyFileSync(p, backup);
    if (SECRET.test(oldText)) warn(`Backup ${backup} contains a plaintext key. Delete it after you verify the setup.`);
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.tmp-${STAMP}`);
  fs.writeFileSync(tmp, newText);
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, p);
  summary.push(`${name}: updated`);
  return "applied";
}

// Removes comments and trailing commas outside strings, so JSONC files parse as JSON.
function stripJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else if (c === ",") {
      let j = i + 1;
      while (j < text.length) {
        if (/\s/.test(text[j])) j++;
        else if (text[j] === "/" && text[j + 1] === "/") while (j < text.length && text[j] !== "\n") j++;
        else if (text[j] === "/" && text[j + 1] === "*") j = text.indexOf("*/", j + 2) < 0 ? text.length : text.indexOf("*/", j + 2) + 2;
        else break;
      }
      if (text[j] !== "}" && text[j] !== "]") out += c;
    } else out += c;
  }
  return out;
}

const parseJson = (p, text) => JSON.parse(p.endsWith(".jsonc") ? stripJsonc(text) : text);

function loadJson(p) {
  if (!fs.existsSync(p)) return {};
  try {
    return parseJson(p, fs.readFileSync(p, "utf8"));
  } catch (e) {
    warn(`${p} is not valid JSON (${e.message}). Edit it by hand.`);
    return null;
  }
}

function proposeJson(name, p, data) {
  // Skip formatting-only rewrites of files that already hold the wanted values.
  if (fs.existsSync(p) && deepEqual(parseJson(p, fs.readFileSync(p, "utf8")), data)) {
    say(`${GREEN}✓ ${name}: already up to date${RESET}`);
    summary.push(`${name}: unchanged`);
    return "unchanged";
  }
  return proposeFile(name, p, `${JSON.stringify(data, null, 2)}\n`);
}

// ---------- auth ----------

function bifrostJson(bifrost, ...argv) {
  const res = run([bifrost, "--output", "json", ...argv], { capture: true });
  try {
    return res.code === 0 ? JSON.parse(res.stdout) : {};
  } catch {
    return {};
  }
}

function latestBifrostCliVersion() {
  const res = run(["curl", "-fsS", "-m", "10", BIFROST_CLI_LATEST_URL], { capture: true });
  return res.code === 0 ? parseVersion(res.stdout) : null;
}

// Offers to install or update the Bifrost CLI. Returns its path, or null in a dry run without it.
function setupBifrostCli() {
  const bifrost = findBifrost();
  const latest = latestBifrostCliVersion();
  const latestText = latest ? versionText(latest) : "the latest version";
  if (!latest) warn(`Cannot read the latest Bifrost CLI version from ${BIFROST_CLI_LATEST_URL}.`);

  if (!bifrost) {
    say(`The Bifrost CLI is not installed. SSO mode needs it. Command to run:\n  ${shellJoin(BIFROST_CLI_INSTALL)}`);
    if (!which("npx")) die("The installer needs npx (Node.js). Install Node.js, or use --auth key.");
    if (!ask(`Install the Bifrost CLI (${latestText})?`)) {
      if (args.dryRun) return null;
      die("SSO mode needs the Bifrost CLI. Install it, or run this script with --auth key.");
    }
    say(`${DIM}The installer asks whether to add the CLI to your PATH. Either answer works: this setup uses the full path.${RESET}`);
    if (run(BIFROST_CLI_INSTALL).code !== 0 || !fs.existsSync(BIFROST_CLI_PATH))
      die("The Bifrost CLI installer failed. Fix the error above and run this script again.");
    summary.push(`Bifrost CLI: installed ${latestText}`);
    return BIFROST_CLI_PATH;
  }

  const current = parseVersion(run([bifrost, "version"], { capture: true }).stdout);
  const currentText = current ? versionText(current) : "unknown version";
  if (latest && current && compareVersions(current, latest) >= 0) {
    say(`${GREEN}✓ Bifrost CLI ${currentText} is the latest version${RESET}`);
  } else if (latest) {
    say(`Bifrost CLI ${currentText} is installed. The latest version is ${latestText}.`);
    if (ask(`Update the Bifrost CLI to ${latestText}?`)) {
      if (run([bifrost, "update"]).code !== 0) warn("The update failed. Continuing with the installed version.");
      else summary.push(`Bifrost CLI: updated to ${latestText}`);
    }
  }
  return bifrost;
}

function setupAuth() {
  section(`Credential (${args.auth === "key" ? "virtual key in Keychain" : "Bifrost CLI SSO"})`);
  if (args.auth === "key") {
    warn("Virtual keys are long-lived and not tied to your sign-in. Use SSO unless you cannot sign in with a browser.");
    const exists =
      run(["/usr/bin/security", "find-generic-password", "-s", KEYCHAIN_SERVICE], { capture: true }).code === 0;
    if (exists) say(`${GREEN}✓ Keychain item found${RESET}`);
    const prompt = exists
      ? `Keychain item '${KEYCHAIN_SERVICE}' exists. Replace it with a new key?`
      : `Store your Bifrost virtual key in Keychain as '${KEYCHAIN_SERVICE}'?`;
    // Enter keeps a stored key; only a new store defaults to yes.
    if (ask(prompt, !exists)) {
      say("Paste the key at the prompt. It does not show on screen or in shell history.");
      // A trailing -w makes security prompt for the secret.
      run(["/usr/bin/security", "add-generic-password", "-U", "-a", os.userInfo().username, "-s", KEYCHAIN_SERVICE, "-w"], {
        check: true,
      });
      summary.push("Keychain: key stored");
    }
    say("macOS asks once whether 'security' can read the item. Choose 'Always Allow'.");
    return;
  }

  const bifrost = setupBifrostCli();
  if (!bifrost) return;

  const contexts = bifrostJson(bifrost, "context", "list").data || [];
  const match = contexts.find((c) => (c.base_url || "").replace(/\/+$/, "") === BASE_URL);
  if (match) {
    args.context = match.id;
    say(`${GREEN}✓ Using Bifrost CLI context '${args.context}'${RESET}`);
  } else {
    args.context = DEFAULT_CONTEXT;
    const cmd = [bifrost, "context", "add", args.context, "--base-url", BASE_URL];
    if (args.dryRun) {
      say(`Would add Bifrost CLI context '${args.context}': ${shellJoin(cmd)}`);
      return;
    }
    run(cmd, { capture: true, check: true });
    say(`${GREEN}✓ Added Bifrost CLI context '${args.context}' for ${BASE_URL}${RESET}`);
    summary.push(`Bifrost CLI: context '${args.context}' added`);
  }

  const status = bifrostJson(bifrost, "--context", args.context, "auth", "status");
  const tokenOk = run(credentialCommand(), { capture: true }).code === 0;
  if (status.has_enterprise_sso_session && tokenOk) {
    say(`${GREEN}✓ Signed in with SSO${RESET}`);
    return;
  }
  const cmd = [bifrost, "--context", args.context, "auth", "login"];
  say(`No working SSO session. Command to run:\n  ${shellJoin(cmd)}`);
  if (!ask("Sign in now? This opens your browser.")) {
    if (!args.dryRun) die("SSO mode needs a sign-in. Run the command above, then try again.");
    return;
  }
  if (run(cmd).code !== 0) die("Sign-in failed. Fix the error above and run this script again.");
  summary.push("Bifrost CLI: signed in");
}

// ---------- targets ----------

let liveModelsCache;

// Models the caller may use on Bifrost, and the subset fit for coding agents with names and limits.
function liveModels() {
  liveModelsCache ??= fetchLiveModels();
  return liveModelsCache;
}

// Returns null for any unusable answer, so callers keep the configured models instead of removing them.
async function fetchLiveModels() {
  const token = run(credentialCommand(), { capture: true }).stdout.trim();
  if (!token) return null;
  const [listing, catalog] = await Promise.all([getJson(`${BASE_URL}/openai/v1/models`, token), getJson(MODELS_DEV_URL)]);
  if (!Array.isArray(listing?.data) || !catalog || typeof catalog !== "object") return null;
  const available = new Set(listing.data.map((m) => m?.id).filter((id) => typeof id === "string"));
  if (!available.size) return null;
  const usable = {};
  for (const modelId of [...available].sort()) {
    const slash = modelId.indexOf("/");
    const upstream = slash < 0 ? modelId : modelId.slice(0, slash);
    const name = slash < 0 ? "" : modelId.slice(slash + 1);
    const info = OPENCODE_UPSTREAMS.includes(upstream) ? catalog[upstream]?.models?.[name] : null;
    // Dated snapshots duplicate their alias.
    if (
      !info ||
      !info.tool_call ||
      info.status === "deprecated" ||
      !(info.modalities?.output ?? ["text"]).includes("text") ||
      /-\d{4}-?\d{2}-?\d{2}$/.test(name)
    )
      continue;
    const limit = Object.fromEntries(Object.entries(info.limit || {}).filter(([k]) => k === "context" || k === "output"));
    usable[modelId] = {
      name: info.name ?? name,
      limit,
      reasoning: Boolean(info.reasoning),
      image: (info.modalities?.input ?? []).includes("image"),
    };
  }
  return Object.keys(usable).length ? { available, usable } : null;
}

// Earlier versions of this script exported BIFROST_TOKEN in ~/.zprofile. No tool reads it now.
function removeOwnShellBlock() {
  const p = path.join(HOME, ".zprofile");
  const before = readText(p);
  const text = before.replace(
    new RegExp(`\\n*^${escapeRegex(MARK_BEGIN)}\\n[\\s\\S]*?^${escapeRegex(MARK_END)}\\n?`, "gm"),
    "\n",
  );
  if (text === before) return;
  say("An earlier version of this script exported BIFROST_TOKEN in ~/.zprofile. No tool needs it now. Remove the block:");
  proposeFile("~/.zprofile", p, text.trim() ? `${text.replace(/\n+$/, "")}\n` : "");
}

function opencodePluginSource() {
  const header = args.auth === "key" ? ["x-bf-vk", ""] : ["authorization", "Bearer "];
  return `// Generated by bifrost-setup.mjs. Do not edit: the script writes this file again.
// Gives OpenCode a current Bifrost credential for each model request and MCP connection.
import { execFile } from "node:child_process";

const GATEWAY = ${JSON.stringify(BASE_URL)};
const COMMAND = ${JSON.stringify(credentialCommand())};
const MCP_HEADER = ${JSON.stringify(header)};
const REFRESH_MS = ${HELPER_TTL_MS / 3};
const RETRY_MS = 30000;
const CHECK_MS = 60000;

let cached = { value: "", at: 0, failedAt: 0 };
let pending;

function fetchCredential() {
  return new Promise((resolve) => {
    execFile(COMMAND[0], COMMAND.slice(1), { encoding: "utf8", timeout: 15000 }, (error, stdout) => {
      const value = error ? "" : String(stdout).trim();
      if (value) cached = { value, at: Date.now(), failedAt: 0 };
      else {
        cached.failedAt = Date.now();
        console.error(\`bifrost-auth: cannot get a Bifrost credential: \${error?.message ?? "empty output"}\`);
      }
      resolve(cached.value);
    });
  });
}

// Runs the command without blocking OpenCode, at most once at a time, and waits after a failure.
function credential() {
  const now = Date.now();
  if (cached.value && now - cached.at < REFRESH_MS) return Promise.resolve(cached.value);
  if (cached.failedAt && now - cached.failedAt < RETRY_MS) return Promise.resolve(cached.value);
  pending ??= fetchCredential().finally(() => {
    pending = undefined;
  });
  return pending;
}

function isGateway(url) {
  try {
    return new URL(url).origin === GATEWAY;
  } catch {
    return false;
  }
}

export default {
  id: "bifrost-auth",
  async setup(ctx) {
    await credential();
    await ctx.session.hook("http.request", async (event) => {
      if (!isGateway(event.request?.url)) return;
      const value = await credential();
      if (!value) return;
      const headers = new Headers(event.request.headers);
      headers.set("authorization", \`Bearer \${value}\`);
      event.request = new Request(event.request, { headers });
    });
    let applied = "";
    let hasGateway = false;
    // Uses the cached credential: the check below keeps it current.
    await ctx.mcp.transform((draft) => {
      const servers = draft.list().filter(([, server]) => isGateway(server?.url));
      hasGateway = servers.length > 0;
      if (!hasGateway || !cached.value) return;
      for (const [name, server] of servers)
        draft.set(name, { ...server, headers: { ...server.headers, [MCP_HEADER[0]]: MCP_HEADER[1] + cached.value } });
      applied = cached.value;
    });
    // MCP headers are fixed for a connection, so reconnect when the credential changes or first becomes available.
    const timer = setInterval(async () => {
      if (!hasGateway) return;
      const value = await credential();
      if (value && value !== applied) Promise.resolve(ctx.mcp.reload()).catch(() => {});
    }, CHECK_MS);
    timer.unref?.();
  },
};
`;
}

// The plugin uses an OpenCode API without documentation, so check that OpenCode reaches Bifrost through it.
function checkOpencode(data) {
  const model = [data.small_model, data.model].find((m) => typeof m === "string" && m.startsWith("bifrost/"));
  if (!model) return;
  say(`\nChecking that OpenCode reaches Bifrost through the plugin (one short request to ${model})...`);
  const env = { ...process.env };
  delete env.BIFROST_TOKEN;
  delete env.BIFROST_VK;
  const r = spawnSync("opencode", ["run", "--standalone", "-m", model, "Reply with exactly: OK"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd: os.tmpdir(), env, timeout: 150000,
  });
  if (r.status === 0 && /\bOK\b/.test(r.stdout ?? "")) {
    say(`${GREEN}✓ OpenCode works with Bifrost${RESET}`);
    return;
  }
  const lines = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim());
  const reason = r.error ? r.error.message : lines.filter((l) => l && !l.startsWith("timestamp=")).pop() ?? `exit code ${r.status}`;
  warn(`OpenCode did not reach Bifrost: ${reason}`);
  summary.push(`OpenCode: NOT working (${reason.slice(0, 100)})`);
}

// The OpenCode background service starts with the env from service.json, which can hold an old token in plain text.
function cleanOpencodeService() {
  const p = path.join(OPENCODE_DIR, "service.json");
  const data = loadJson(p);
  const env = data?.env && typeof data.env === "object" ? data.env : {};
  const keys = Object.keys(env).filter((k) => /^BIFROST_/.test(k) || /(?:sk|ck)-bf-/.test(String(env[k])));
  if (!keys.length) return;
  warn(`${p} gives the OpenCode service these variables: ${keys.join(", ")}. They can hold an old Bifrost token in plain text.`);
  // No diff: the file also holds the service password.
  if (!ask(`Remove ${keys.join(", ")} from service.json?`)) {
    summary.push("OpenCode service: kept old Bifrost variables in service.json");
    return;
  }
  for (const k of keys) delete env[k];
  if (!Object.keys(env).length) delete data.env;
  fs.copyFileSync(p, `${p}.bak-${STAMP}`);
  fs.writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  warn(`Backup ${p}.bak-${STAMP} contains the old values. Delete it after you verify the setup.`);
  summary.push("OpenCode service: removed old Bifrost variables");
}

async function setupOpencode() {
  section("OpenCode");
  if (!which("opencode")) {
    say(`${DIM}Not installed, skipped.${RESET}`);
    return;
  }
  const json = path.join(OPENCODE_DIR, "opencode.json");
  const jsonc = path.join(OPENCODE_DIR, "opencode.jsonc");
  const p = !fs.existsSync(json) && fs.existsSync(jsonc) ? jsonc : json;
  let data = loadJson(p);
  if (data === null) {
    summary.push(`OpenCode: NOT set up (${p} cannot be read)`);
    return;
  }
  if (p === jsonc) warn(`${p} is a JSONC file. A change rewrites it as plain JSON, so its comments are lost (a backup keeps them).`);

  say("A small OpenCode plugin gets a current Bifrost credential for each request, so OpenCode needs no environment variable:");
  const pluginResult = proposeFile("OpenCode plugin", path.join(OPENCODE_PLUGIN_DIR, "server.js"), opencodePluginSource());
  proposeFile(
    "OpenCode plugin package",
    path.join(OPENCODE_PLUGIN_DIR, "package.json"),
    `${JSON.stringify({ name: "bifrost-auth", private: true, type: "module" }, null, 2)}\n`,
  );
  if (pluginResult === "skipped") summary.push("OpenCode: NOT able to authenticate without the plugin");
  cleanOpencodeService();
  say();
  setDefault(data, "$schema", "https://opencode.ai/config.json");
  const provider = setDefault(setDefault(data, "provider", {}), "bifrost", {});
  // Must be @ai-sdk/openai (Responses API); GPT-6.1 Sol rejects tools on Chat Completions.
  provider.npm = "@ai-sdk/openai";
  setDefault(provider, "name", "Bifrost");
  const options = setDefault(provider, "options", {});
  options.baseURL = `${BASE_URL}/openai/v1`;
  options.apiKey = OPENCODE_KEY_FALLBACK;
  if (options.headers && "x-bf-vk" in options.headers) {
    // The plugin sets the credential; a literal header value may hold a plaintext key.
    delete options.headers["x-bf-vk"];
    if (!Object.keys(options.headers).length) delete options.headers;
  }
  const models = setDefault(provider, "models", {});
  const live = await liveModels();
  if (!live) {
    warn("Cannot fetch the model list. Adding the default models only.");
    for (const [id, spec] of Object.entries(OPENCODE_MODELS)) setDefault(models, id, structuredClone(spec));
  } else {
    say(`${GREEN}✓ ${Object.keys(live.usable).length} current models with tool support are available to you on Bifrost${RESET}`);
    for (const id of Object.keys(models)) if (!live.available.has(id)) delete models[id];
    for (const [id, spec] of Object.entries(live.usable)) {
      const entry = setDefault(models, id, {});
      setDefault(entry, "name", spec.name);
      entry.limit = structuredClone(spec.limit);
    }
  }
  // Without these, OpenCode can fall back to a non-Bifrost provider.
  for (const [key, fallback] of [["model", OPENCODE_MODEL], ["small_model", OPENCODE_SMALL_MODEL]]) {
    const current = typeof data[key] === "string" ? data[key] : "";
    if (current.startsWith("bifrost/") && current.slice(8) in models) continue;
    const first = Object.keys(models)[0];
    data[key] = fallback.slice(8) in models || !first ? fallback : `bifrost/${first}`;
  }
  const configResult = proposeJson("OpenCode", p, data);

  say(`\nBifrost MCP server for OpenCode (optional, ${MCP_BLURB}):`);
  data = loadJson(p);
  if (data === null) return;
  // The plugin adds the credential header when OpenCode connects.
  // The plugin replaces this header on each connection. Without the plugin, a set BIFROST_TOKEN still works.
  const fallback = args.auth === "key" ? { "x-bf-vk": "{env:BIFROST_TOKEN}" } : { authorization: "Bearer {env:BIFROST_TOKEN}" };
  setDefault(data, "mcp", {}).bifrost = { type: "remote", url: `${BASE_URL}/mcp`, headers: fallback };
  proposeJson("OpenCode MCP", p, data);

  if (!args.dryRun && ["applied", "unchanged"].includes(pluginResult) && ["applied", "unchanged"].includes(configResult))
    checkOpencode(data);
}

function claudeUsesClaudeAiLogin() {
  try {
    return JSON.parse(run(["claude", "auth", "status"], { capture: true }).stdout).authMethod === "claude.ai";
  } catch {
    return false;
  }
}

const tilde = (p) => (p === HOME || p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p);

function remoteHost(url) {
  try {
    const u = new URL(url);
    return ["http:", "https:"].includes(u.protocol) ? u.hostname : null;
  } catch {
    return null;
  }
}

const isLoopback = (host) => ["localhost", "[::1]", "0.0.0.0"].includes(host) || /^127(\.\d{1,3}){3}$/.test(host);
// Anthropic-hosted connectors work only through the claude.ai login.
const isAnthropicHosted = (host) => /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(host);

// Connected claude.ai connectors, from lines like "claude.ai Linear: https://mcp.linear.app/mcp - ✔ Connected".
function claudeAiConnectors() {
  say(`${DIM}Reading your claude.ai connectors (claude mcp list)...${RESET}`);
  const out = run(["claude", "mcp", "list"], { capture: true }).stdout;
  const found = [];
  for (const line of out.split("\n")) {
    const m = /^claude\.ai (.+?): (\S+).* - (.*)$/.exec(line.trim());
    if (!m || !/connected/i.test(m[3]) || /not connected|disconnected/i.test(m[3])) continue;
    const host = remoteHost(m[2]);
    if (!host || isAnthropicHosted(host)) continue;
    const name = m[1].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "connector";
    // An http server does not fall back to SSE.
    const type = new URL(m[2]).pathname.replace(/\/+$/, "").endsWith("/sse") ? "sse" : "http";
    found.push({ name, server: { type, url: m[2] }, from: `claude.ai connector "${m[1]}"`, connector: true });
  }
  return found;
}

// Remote servers that 'claude mcp add' put in local scope (the default), so they load in one project only.
function localScopeServers(state) {
  const found = new Map();
  const conflicts = new Set();
  for (const [project, cfg] of Object.entries(state.projects ?? {})) {
    for (const [name, server] of Object.entries(cfg?.mcpServers ?? {})) {
      const host = ["http", "sse"].includes(server?.type) ? remoteHost(server.url) : null;
      if (!host || isLoopback(host) || new URL(server.url).origin === BASE_URL) continue;
      const seen = found.get(name);
      if (!seen) found.set(name, { name, server, projects: [project] });
      else if (deepEqual(seen.server, server)) seen.projects.push(project);
      else conflicts.add(name);
    }
  }
  for (const name of conflicts) {
    say(`${DIM}MCP server '${name}' has different settings in different projects, so it stays in local scope.${RESET}`);
    found.delete(name);
  }
  return [...found.values()].map((c) => ({
    ...c,
    from: `local scope in ${c.projects.map(tilde).join(", ")}`,
  }));
}

// Numbered choice: Enter selects none, "a" all, or a list such as "1,3".
function chooseItems(prompt, count) {
  if (args.dryRun) {
    say(`${DIM}(dry run: not applied)${RESET}`);
    return [];
  }
  for (;;) {
    const answer = input(`${prompt} [Enter = none, a = all, or numbers like 1,3] `);
    if (answer === null) {
      say();
      return [];
    }
    const a = answer.trim().toLowerCase();
    // Enter adds nothing: some local servers belong to one project on purpose.
    if (["", "n", "no", "none"].includes(a)) return [];
    if (["a", "all"].includes(a)) return [...Array(count).keys()];
    const picks = a.split(/[\s,]+/).map(Number);
    if (picks.every((n) => Number.isInteger(n) && n >= 1 && n <= count)) return [...new Set(picks)].map((n) => n - 1);
  }
}

let claudeStateBackedUp = false;

// 'claude mcp' commands write ~/.claude.json, so copy it first, like proposeFile does.
function backupClaudeState() {
  if (claudeStateBackedUp || !fs.existsSync(CLAUDE_STATE)) return;
  const backup = `${CLAUDE_STATE}.bak-${STAMP}`;
  fs.copyFileSync(CLAUDE_STATE, backup);
  fs.chmodSync(backup, 0o600);
  claudeStateBackedUp = true;
  say(`${DIM}Backup: ${backup}${RESET}`);
}

// Connectors stop loading with Bifrost, and local-scope servers load in one project only.
function offerUserScopeMcp(usesClaudeAi) {
  const state = loadJson(CLAUDE_STATE);
  if (state === null) return;
  const user = state.mcpServers ?? {};
  const picked = [];
  const known = () => [...Object.values(user), ...picked.map((p) => p.server)];
  // Local entries first: they keep the server name, so an existing sign-in can still match.
  for (const c of [...localScopeServers(state), ...(usesClaudeAi ? claudeAiConnectors() : [])]) {
    // A connector has no settings of its own, so any server for its URL replaces it.
    if (known().some((s) => (c.connector ? s?.url === c.server.url : deepEqual(s, c.server)))) continue;
    const clash = Object.hasOwn(user, c.name) ? "a user-scope server" : picked.some((p) => p.name === c.name) ? "another listed server" : null;
    if (clash) {
      say(`${DIM}MCP server '${c.name}' (${c.from}) has the same name as ${clash}, so it is not listed.${RESET}`);
      continue;
    }
    picked.push(c);
  }
  if (!picked.length) return;

  say("\nThese MCP servers will not load in all your projects after this setup:");
  picked.forEach((c, i) => say(`  ${i + 1}. ${c.name}  ${c.server.url}\n     ${DIM}${c.from}${RESET}`));
  say("Adding them in user scope makes them load in every project. Local-scope entries stay as they are.");
  const chosen = chooseItems("Add them in user scope?", picked.length);
  const added = [];
  if (chosen.length) backupClaudeState();
  for (const i of chosen) {
    const c = picked[i];
    const r = run(["claude", "mcp", "add-json", "-s", "user", c.name, JSON.stringify(c.server)], { capture: true });
    if (r.code === 0) added.push(c.name);
    else warn(`Cannot add '${c.name}': ${(r.stderr || r.stdout).trim().split("\n").pop()}`);
  }
  if (added.length) {
    say(`${GREEN}✓ Added in user scope: ${added.join(", ")}${RESET}`);
    say("  Servers that use OAuth may ask you to sign in once: run /mcp in Claude Code.");
    summary.push(`Claude Code MCP servers in user scope: added ${added.join(", ")}`);
  } else {
    summary.push("Claude Code MCP servers in user scope: skipped");
  }
}

function setupClaudeCode() {
  section("Claude Code");
  if (!which("claude")) {
    say(`${DIM}Not installed, skipped.${RESET}`);
    return;
  }
  const p = path.join(HOME, ".claude/settings.json");
  const data = loadJson(p);
  if (data === null) return;

  const usesClaudeAi = claudeUsesClaudeAiLogin();
  if (usesClaudeAi) {
    warn(
      "Claude Code uses your claude.ai login now. With Bifrost, your organization's claude.ai " +
        "connectors (Gmail, Drive, Linear and others) stop loading in Claude Code.",
    );
    say("  Connectors that Anthropic hosts (such as Gmail and Drive) cannot be added another way.");
    say("  To get them back later, remove 'apiKeyHelper' from the settings and run /login.");
  }
  offerUserScopeMcp(usesClaudeAi);

  data.apiKeyHelper = shellJoin(credentialCommand());
  const env = setDefault(data, "env", {});
  env.ANTHROPIC_BASE_URL = `${BASE_URL}/anthropic`;
  if (args.auth === "oauth") env.CLAUDE_CODE_API_KEY_HELPER_TTL_MS = String(HELPER_TTL_MS);
  for (const v of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) {
    // Both take precedence over apiKeyHelper.
    if (v in env) {
      warn(`${p} sets ${v} in its env block. It overrides apiKeyHelper, so Claude Code would not use the Bifrost credential.`);
      if (ask(`Remove ${v} from the env block?`)) delete env[v];
      else summary.push(`Claude Code settings: kept ${v} (overrides Bifrost)`);
    }
    if (process.env[v]) warn(`${v} is set in your shell. It overrides apiKeyHelper. Unset it.`);
  }
  const version = parseVersion(run(["claude", "--version"], { capture: true }).stdout);
  if (version && compareVersions(version, CLAUDE_TOOL_SEARCH_DEFAULT) < 0) env.ENABLE_TOOL_SEARCH = "true";
  if ("CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS" in env)
    warn("CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS is set. It forces tool search off. Remove it.");
  proposeJson("Claude Code settings", p, data);

  say(`\nBifrost MCP server for Claude Code (optional, ${MCP_BLURB}):`);
  const wanted = { type: "http", url: `${BASE_URL}/mcp`, headersHelper: mcpHeadersCommand() };
  const current = (loadJson(CLAUDE_STATE) || {}).mcpServers?.bifrost;
  if (deepEqual(current, wanted)) {
    say(`${GREEN}✓ Claude Code MCP: already up to date${RESET}`);
    summary.push("Claude Code MCP: unchanged");
    return;
  }
  const exists = run(["claude", "mcp", "get", "bifrost"], { capture: true }).code === 0;
  const cmds = [
    ...(exists ? [["claude", "mcp", "remove", "bifrost", "-s", "user"]] : []),
    ["claude", "mcp", "add-json", "-s", "user", "bifrost", JSON.stringify(wanted)],
  ];
  for (const c of cmds) say(`  ${shellJoin(c)}`);
  if (ask("Run these commands?")) {
    backupClaudeState();
    for (const c of cmds) run(c, { check: c[2] === "add-json" });
    summary.push("Claude Code MCP: updated");
  } else {
    summary.push("Claude Code MCP: skipped");
  }
}

function tomlSetTopLevel(text, key, literal) {
  const split = text.search(/^\s*\[/m);
  let head = split < 0 ? text : text.slice(0, split);
  const tail = split < 0 ? "" : text.slice(split);
  const line = `${key} = ${literal}`;
  if (new RegExp(`^${key}\\s*=`, "m").test(head)) head = head.replace(new RegExp(`^${key}\\s*=.*$`, "gm"), () => line);
  else head = `${line}\n${head}`;
  return head + tail;
}

function tomlSetTable(text, header, body) {
  const block = `[${header}]\n${body}\n`;
  const pattern = new RegExp(`^\\[${escapeRegex(header)}\\]\\n[\\s\\S]*?(?=^\\[|(?![\\s\\S]))`, "m");
  if (pattern.test(text)) return `${text.replace(pattern, () => `${block}\n`).replace(/\n+$/, "")}\n`;
  return `${text.replace(/\n+$/, "")}\n\n${block}`;
}

// Codex parses the proposed config in a scratch home, so a broken file never replaces a working one.
function tomlValid(text) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-setup-"));
  try {
    fs.writeFileSync(path.join(scratch, "config.toml"), text);
    const res = run(["codex", "mcp", "list"], { capture: true, env: { ...process.env, CODEX_HOME: scratch } });
    if (res.code === 0) return true;
    const reason = res.stderr.trim().split("\n").filter((l) => !l.startsWith("WARNING")).join(" ").slice(0, 300);
    warn(`Codex cannot read the proposed config.toml (${reason}). Edit it by hand.`);
    return false;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function setupCodex() {
  section("Codex");
  if (!which("codex")) {
    say(`${DIM}Not installed, skipped.${RESET}`);
    return;
  }
  const p = path.join(HOME, ".codex/config.toml");
  const cmd = credentialCommand();
  let text = readText(p);
  text = tomlSetTopLevel(text, "model_provider", '"bifrost"');
  text = tomlSetTopLevel(text, "model", `"${CODEX_MODEL}"`);
  text = tomlSetTable(
    text,
    "model_providers.bifrost",
    ['name = "Bifrost"', `base_url = "${BASE_URL}/openai/v1"`, 'wire_api = "responses"'].join("\n"),
  );
  // Codex runs this command itself and again after a 401, so expired SSO tokens refresh.
  text = tomlSetTable(
    text,
    "model_providers.bifrost.auth",
    [
      `command = ${JSON.stringify(cmd[0])}`,
      `args = [${cmd.slice(1).map((x) => JSON.stringify(x)).join(", ")}]`,
      "timeout_ms = 15000",
      `refresh_interval_ms = ${HELPER_TTL_MS}`,
    ].join("\n"),
  );
  if (tomlValid(text)) proposeFile("Codex provider", p, text);

  say(`\nBifrost MCP server for Codex (optional, ${MCP_BLURB}):`);
  text = tomlSetTable(
    readText(p),
    "mcp_servers.bifrost",
    [`url = "${BASE_URL}/mcp"`, `http_headers_helper = ${JSON.stringify(mcpHeadersCommand())}`].join("\n"),
  );
  if (tomlValid(text)) proposeFile("Codex MCP", p, text);
}

async function setupPi() {
  section("Pi");
  if (!which("pi")) {
    say(`${DIM}Not installed, skipped.${RESET}`);
    return;
  }
  // Pi prefers a stored auth.json key over models.json, so a stored Bifrost key would hide the new setting.
  const authPath = path.join(PI_DIR, "auth.json");
  const auth = loadJson(authPath);
  if (auth?.bifrost) {
    warn(`${authPath} stores a Bifrost key in plain text. Pi uses that key before the setting below. Remove it:`);
    delete auth.bifrost;
    if (proposeJson("Pi stored key", authPath, auth) === "skipped") summary.push("Pi: kept the stored Bifrost key (overrides the setup)");
  }

  const modelsPath = path.join(PI_DIR, "models.json");
  const config = loadJson(modelsPath);
  if (config !== null) await setupPiModels(modelsPath, config);

  say(`\nBifrost MCP server for Pi (optional, ${MCP_BLURB}):`);
  const mcpPath = path.join(PI_DIR, "mcp.json");
  const mcp = loadJson(mcpPath);
  if (mcp === null) return;
  // Pi runs a !command header value on each connection, so an expired SSO token is replaced.
  const headers =
    args.auth === "key"
      ? { "x-bf-vk": `!${shellJoin(credentialCommand())}` }
      : { Authorization: `!printf 'Bearer %s' "$(${shellJoin(credentialCommand())})"` };
  setDefault(mcp, "mcpServers", {}).bifrost = { url: `${BASE_URL}/mcp`, headers };
  proposeJson("Pi MCP", mcpPath, mcp);
}

async function setupPiModels(modelsPath, config) {
  setDefault(config, "$schema", "https://pi.dev/schemas/models.schema.json");
  const provider = setDefault(setDefault(config, "providers", {}), "bifrost", {});
  setDefault(provider, "name", "Bifrost");
  provider.baseUrl = `${BASE_URL}/openai/v1`;
  // GPT-6.1 Sol rejects tools on Chat Completions; the Responses API works for all Bifrost models.
  provider.api = "openai-responses";
  provider.apiKey = `!${shellJoin(credentialCommand())}`;
  provider.authHeader = true;
  if (provider.headers && "x-bf-vk" in provider.headers) {
    delete provider.headers["x-bf-vk"];
    if (!Object.keys(provider.headers).length) delete provider.headers;
  }
  const models = Array.isArray(provider.models) ? provider.models : [];
  const live = await liveModels();
  if (!live) {
    warn("Cannot fetch the model list. Adding the default models only.");
    for (const [id, spec] of Object.entries(OPENCODE_MODELS))
      if (!models.some((m) => m.id === id))
        // All default models support thinking and image input.
        models.push({ id, name: spec.name, contextWindow: spec.limit.context, maxTokens: spec.limit.output, reasoning: true, input: ["text", "image"] });
  } else {
    say(`${GREEN}✓ ${Object.keys(live.usable).length} current models with tool support are available to you on Bifrost${RESET}`);
    for (let i = models.length - 1; i >= 0; i--) if (!live.available.has(models[i].id)) models.splice(i, 1);
    for (const [id, spec] of Object.entries(live.usable)) {
      let entry = models.find((m) => m.id === id);
      if (!entry) models.push((entry = { id }));
      setDefault(entry, "name", spec.name);
      if (spec.limit.context) entry.contextWindow = spec.limit.context;
      if (spec.limit.output) entry.maxTokens = spec.limit.output;
      entry.reasoning = spec.reasoning;
      entry.input = spec.image ? ["text", "image"] : ["text"];
    }
  }
  provider.models = models;
  const result = proposeJson("Pi models", modelsPath, config);
  // A default that names a provider Pi does not have would stop Pi at startup.
  if (result === "skipped" || !models.length) {
    say(`${DIM}Pi settings: skipped, because models.json has no Bifrost models.${RESET}`);
    return;
  }

  const settingsPath = path.join(PI_DIR, "settings.json");
  const settings = loadJson(settingsPath);
  if (settings === null) return;
  const ids = new Set(models.map((m) => m.id));
  // Without these, Pi can start on a provider that does not use Bifrost.
  if (settings.defaultProvider !== "bifrost" || !ids.has(settings.defaultModel)) {
    settings.defaultProvider = "bifrost";
    settings.defaultModel = ids.has(PI_MODEL) ? PI_MODEL : models[0].id;
  }
  proposeJson("Pi settings", settingsPath, settings);
}

function explainCursor() {
  section("Cursor (manual)");
  if (!fs.existsSync("/Applications/Cursor.app") && !which("cursor")) {
    say(`${DIM}Not installed, skipped.${RESET}`);
    return;
  }
  say("Cursor keeps its model settings in the app. In Cursor, open Settings > Models and set:");
  say("  1. OpenAI API Key: a Bifrost virtual key.");
  say(`     Cursor cannot use the SSO token, because the field takes a fixed key. Get a key at:`);
  say(`     ${VIRTUAL_KEYS_URL}`);
  say(`  2. Override OpenAI Base URL: on, ${BASE_URL}/cursor`);
  say("  3. Add or search model: Bifrost models as provider/model, for example openai/gpt-6.1-sol.");
  say(`${DIM}The base URL applies to all OpenAI models in Cursor. Keep the key only in Cursor, not in a file.${RESET}`);
}

function explainClaudeDesktop() {
  section("Claude Desktop (manual)");
  if (!fs.existsSync("/Applications/Claude.app")) {
    say(`${DIM}Not installed, skipped.${RESET}`);
    return;
  }
  say("Claude Desktop needs manual setup. Follow the guide:");
  say(`  ${CLAUDE_DESKTOP_GUIDE}`);
}

function scanForPlaintextKeys() {
  section("Plaintext key check");
  const candidates = [
    ".zprofile", ".zshrc", ".claude.json", ".claude/settings.json",
    ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/service.json",
    ".codex/config.toml", ".bifrost/config.json",
    ".pi/agent/auth.json", ".pi/agent/models.json", ".pi/agent/mcp.json", ".cursor/mcp.json",
  ].map((f) => path.join(HOME, f));
  const hits = candidates.filter((p) => fs.existsSync(p) && SECRET.test(fs.readFileSync(p, "latin1")));
  for (const p of hits) warn(`${p} contains a plaintext key. Remove it and revoke that key in Bifrost.`);
  if (!hits.length) say(`${GREEN}✓ No plaintext keys in known config files${RESET}`);
}

function printNextSteps() {
  section("Summary");
  for (const line of summary) say(/NOT /.test(line) ? `  ${RED}✗ ${line}${RESET}` : `  ${line}`);
  section("Next steps");
  const opencode = which("opencode");
  if (opencode) {
    say("  OpenCode loads the plugin when it starts:");
    say("    - run: opencode service restart");
    say("    - quit and reopen Conductor");
  }
  if (opencode || which("pi")) say("  Run this script again to get models that Bifrost adds later (OpenCode and Pi).");
  say("  Verify:");
  if (which("claude")) {
    say('    claude -p "Reply with exactly: OK" < /dev/null');
    say("    claude mcp list | grep bifrost");
    say("  To add an MCP server to Claude Code for all projects, use: claude mcp add -s user ...");
    say(`  ${DIM}Without -s user, it loads only in the project where you ran the command.${RESET}`);
  }
  if (which("codex")) say('    codex exec --skip-git-repo-check "Reply with exactly: OK" < /dev/null');
  if (which("pi")) say('    pi -p "Reply with exactly: OK" < /dev/null');
  if (opencode) say('    opencode run "Reply with exactly: OK"');
}

async function main() {
  if (process.platform !== "darwin") die("This script supports macOS only (it uses the Keychain).");
  if (Number(process.versions.node.split(".")[0]) < 18) die("This script needs Node.js 18 or later.");
  let parsed;
  try {
    parsed = parseArgs({
      options: { auth: { type: "string" }, "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } },
    }).values;
  } catch (e) {
    die(`${e.message}\n\n${USAGE}`);
  }
  if (parsed.help) {
    say(USAGE);
    return;
  }
  if (parsed.auth && !["oauth", "key"].includes(parsed.auth)) die(`--auth must be oauth or key.\n\n${USAGE}`);
  args.auth = parsed.auth ?? null;
  args.dryRun = Boolean(parsed["dry-run"]);
  openPromptInput();

  if (!args.auth) {
    say("How do you want to sign in to Bifrost?");
    say("  1. SSO with the Bifrost CLI (recommended: no key to handle, requests show your name)");
    say("  2. A virtual key in the macOS Keychain (not recommended: only if you cannot sign in with a browser)");
    let choice = (input("Choose [1]: ") ?? "").trim();
    while (!["", "1", "2"].includes(choice)) choice = (input("Type 1 or 2 [1]: ") ?? "").trim();
    args.auth = choice === "2" ? "key" : "oauth";
  }

  say(`${BOLD}Bifrost setup${RESET}  gateway: ${BASE_URL}  auth: ${args.auth}${args.dryRun ? "  (dry run)" : ""}`);
  say("Each change shows a diff and asks before it writes (Enter = yes). Changed files get a .bak copy.");

  setupAuth();
  removeOwnShellBlock();
  await setupOpencode();
  await setupPi();
  setupClaudeCode();
  setupCodex();
  explainCursor();
  explainClaudeDesktop();
  scanForPlaintextKeys();
  printNextSteps();
}

await main();

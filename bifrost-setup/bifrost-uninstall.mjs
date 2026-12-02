#!/usr/bin/env node
// Remove the local Bifrost setup made by bifrost-setup.mjs, the Bifrost CLI, or the earlier manual guide (macOS).
// Usage: bifrost-uninstall.mjs [--dry-run] [--yes] [--remove-old-backups]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const USAGE = `Usage: bifrost-uninstall.mjs [--dry-run] [--yes] [--remove-old-backups]
   or: curl -fsSL <raw URL> | node --input-type=module - [options]

  --dry-run             Show what the script removes. Change nothing.
  --yes                 Do not ask for confirmation.
  --remove-old-backups  Also delete *.bak-* copies of the config files that mention Bifrost.`;

const HOME = os.homedir();
const HOST = /bifrost\.n8n\.cloud/;
const MENTION = /bifrost/i;
const TOKEN = /(?:sk|ck)-bf-[\w-]+/;
const TOKEN_ALL = new RegExp(TOKEN.source, "g");
const ENV_VARS = ["BIFROST_TOKEN", "BIFROST_VK"];
const MARK_BEGIN = "# >>> bifrost-setup >>>";
const MARK_END = "# <<< bifrost-setup <<<";
const KEYCHAIN_SERVICES = ["bifrost-cli", "bifrost-vk"];
// Lets tests use a scratch keychain instead of the login keychain.
const KEYCHAIN = process.env.BIFROST_UNINSTALL_KEYCHAIN;
const BIFROST_DIR = path.join(HOME, ".bifrost");
const BIFROST_BIN = path.join(BIFROST_DIR, "bin/bifrost");
const SHELL_FILES = [".zprofile", ".zshrc", ".zshenv", ".zlogin", ".bash_profile", ".bashrc", ".profile", ".config/fish/config.fish"];
const FISH_CONF_D = path.join(HOME, ".config/fish/conf.d");
const CLAUDE_SETTINGS = path.join(HOME, ".claude/settings.json");
const CLAUDE_STATE = path.join(HOME, ".claude.json");
const CODEX_CONFIG = path.join(HOME, ".codex/config.toml");
const CODEX_AUTH = path.join(HOME, ".codex/auth.json");
const OPENCODE_CONFIG = path.join(HOME, ".config/opencode/opencode.json");
const OPENCODE_JSONC = path.join(HOME, ".config/opencode/opencode.jsonc");
const OPENCODE_SERVICE = path.join(HOME, ".config/opencode/service.json");
const OPENCODE_PLUGIN_DIR = path.join(HOME, ".config/opencode/plugins/bifrost-auth");
const PI_DIR = path.join(HOME, ".pi/agent");
const CURSOR_MCP = path.join(HOME, ".cursor/mcp.json");
const GATEWAY_ONLY_MODEL = /^(openai|openrouter|vertex|gemini|azure|bedrock|mistral|groq|xai)\//;
const CLAUDE_MODEL_ENV = [
  "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL", "ANTHROPIC_SMALL_FAST_MODEL",
];

const pad = (n) => String(n).padStart(2, "0");
const now = new Date();
const STAMP =
  `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
  `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const BACKUP_DIR = path.join(HOME, `.bifrost-uninstall-backup-${STAMP}`);

const color = (code) => (fs.fstatSync(1).isCharacterDevice() ? code : "");
const [BOLD, DIM, RED, GREEN, YELLOW, RESET] = ["\x1b[1m", "\x1b[2m", "\x1b[31m", "\x1b[32m", "\x1b[33m", "\x1b[0m"].map(color);
const write = (text) => fs.writeSync(1, text);
const say = (msg = "") => write(`${msg}\n`);
const warn = (msg) => say(`${YELLOW}! ${msg}${RESET}`);
const section = (title) => say(`\n${BOLD}== ${title}${RESET}`);
const redact = (text) => text.replace(TOKEN_ALL, (m) => `${m.slice(0, 6)}…`);
const tilde = (p) => (p.startsWith(HOME) ? `~${p.slice(HOME.length)}` : p);
const failures = [];

function die(msg) {
  fs.writeSync(2, `${msg}\n`);
  process.exit(1);
}

function run(argv, { cwd } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd });
  return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function which(cmd) {
  for (const dir of (process.env.PATH || "").split(":")) {
    const p = path.join(dir || ".", cmd);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

const readText = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null);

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

function readJson(p) {
  const text = readText(p);
  if (text === null) return null;
  try {
    return JSON.parse(p.endsWith(".jsonc") ? stripJsonc(text) : text);
  } catch (e) {
    warn(`${tilde(p)} is not plain JSON (${e.message}). Clean it by hand.`);
    return null;
  }
}

// ---------- line-based edits ----------

function splitLines(text) {
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

// Removes the given line indexes, plus one blank line where the removal would leave two in a row.
function dropLines(text, remove) {
  const lines = splitLines(text);
  const out = [];
  let afterRemoval = false;
  lines.forEach((line, i) => {
    if (remove.has(i)) {
      afterRemoval = true;
      return;
    }
    const blank = line.trim() === "";
    const lastBlank = out.length === 0 || out[out.length - 1].trim() === "";
    if (afterRemoval && blank && lastBlank) {
      afterRemoval = false;
      return;
    }
    afterRemoval = false;
    out.push(line);
  });
  if (afterRemoval) while (out.length && out[out.length - 1].trim() === "") out.pop();
  return out.length ? `${out.join("\n")}${text.endsWith("\n") ? "\n" : ""}` : "";
}

const isComment = (line) => /^\s*#/.test(line);

// Indexes of comment runs (consecutive comment lines) that mention Bifrost.
function bifrostCommentRuns(lines) {
  const hits = new Set();
  for (let i = 0; i < lines.length; ) {
    if (!isComment(lines[i])) {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && isComment(lines[j])) j++;
    if (lines.slice(i, j).some((l) => MENTION.test(l))) for (let k = i; k < j; k++) hits.add(k);
    i = j;
  }
  return hits;
}

function cleanShell(text) {
  const lines = splitLines(text);
  const remove = bifrostCommentRuns(lines);
  let inBlock = false;
  lines.forEach((line, i) => {
    if (line.trim() === MARK_BEGIN) inBlock = true;
    if (inBlock) remove.add(i);
    if (line.trim() === MARK_END) inBlock = false;
    if (new RegExp(`^\\s*(export\\s+)?(${ENV_VARS.join("|")})=`).test(line)) remove.add(i);
    if (/^\s*export\s+PATH=.*\.bifrost\/bin/.test(line)) remove.add(i);
    if (new RegExp(`^\\s*set\\s+(-\\S+\\s+)*(${ENV_VARS.join("|")})\\b`).test(line)) remove.add(i);
    if (/^\s*(fish_add_path|set\s+(-\S+\s+)*PATH)\b.*\.bifrost\/bin/.test(line)) remove.add(i);
  });
  return dropLines(text, remove);
}

function cleanCodexToml(text) {
  const lines = splitLines(text);
  const headers = [];
  lines.forEach((line, i) => {
    const m = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (m) headers.push({ i, name: m[1] });
  });
  const spans = headers.map((h, k) => {
    let end = k + 1 < headers.length ? headers[k + 1].i : lines.length;
    // Trailing comments and blank lines belong to the next table.
    while (end > h.i + 1 && (lines[end - 1].trim() === "" || isComment(lines[end - 1]))) end--;
    return { ...h, end };
  });
  const body = (s) => lines.slice(s.i + 1, s.end).filter((l) => !isComment(l)).join("\n");
  const signature = /bifrost\.n8n\.cloud|\/\.bifrost\/bin\/|BIFROST_(TOKEN|VK)|bifrost-vk/;
  const roots = spans.filter((s) => signature.test(body(s))).map((s) => s.name);
  const removedTables = spans.filter((s) => roots.some((r) => s.name === r || s.name.startsWith(`${r}.`)));
  const removedProviders = removedTables
    .map((s) => /^model_providers\.("?)([^".]+)\1$/.exec(s.name)?.[2])
    .filter(Boolean);
  const remove = bifrostCommentRuns(lines);
  for (const s of removedTables) for (let i = s.i; i < s.end; i++) remove.add(i);
  lines.forEach((line, i) => {
    const m = /^\s*model_provider\s*=\s*"([^"]*)"/.exec(line);
    if (m && removedProviders.includes(m[1])) remove.add(i);
    const model = /^\s*model\s*=\s*"([^"]*)"/.exec(line);
    if (model && removedProviders.length && GATEWAY_ONLY_MODEL.test(model[1])) remove.add(i);
  });
  return { text: dropLines(text, remove), tables: removedTables.map((s) => s.name) };
}

// ---------- JSON edits ----------

const mcpIsBifrost = (server) => HOST.test(JSON.stringify(server ?? {})) || MENTION.test(server?.headersHelper ?? "");

function cleanClaudeSettings(data) {
  const removed = [];
  const env = data.env && typeof data.env === "object" ? data.env : {};
  const drop = (obj, key, label) => {
    delete obj[key];
    removed.push(label);
  };
  let gateway = false;
  if (typeof data.apiKeyHelper === "string" && MENTION.test(data.apiKeyHelper)) {
    drop(data, "apiKeyHelper", "apiKeyHelper");
    if ("CLAUDE_CODE_API_KEY_HELPER_TTL_MS" in env) drop(env, "CLAUDE_CODE_API_KEY_HELPER_TTL_MS", "env.CLAUDE_CODE_API_KEY_HELPER_TTL_MS");
  }
  if (HOST.test(env.ANTHROPIC_BASE_URL ?? "")) {
    gateway = true;
    drop(env, "ANTHROPIC_BASE_URL", "env.ANTHROPIC_BASE_URL");
    if (env.ENABLE_TOOL_SEARCH === "true") drop(env, "ENABLE_TOOL_SEARCH", "env.ENABLE_TOOL_SEARCH");
  }
  if ("CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY" in env)
    drop(env, "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY", "env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY");
  for (const [k, v] of Object.entries(env)) if (typeof v === "string" && TOKEN.test(v)) drop(env, k, `env.${k}`);
  if (gateway) {
    for (const k of CLAUDE_MODEL_ENV) if (GATEWAY_ONLY_MODEL.test(env[k] ?? "")) drop(env, k, `env.${k}`);
    if (GATEWAY_ONLY_MODEL.test(data.model ?? "")) drop(data, "model", "model");
  }
  if (data.env && removed.some((r) => r.startsWith("env.")) && !Object.keys(env).length) delete data.env;
  return removed;
}

function cleanOpencode(data) {
  const removed = [];
  const providers = data.provider && typeof data.provider === "object" ? data.provider : {};
  const gone = [];
  for (const [name, p] of Object.entries(providers))
    if (HOST.test(p?.options?.baseURL ?? "")) {
      delete providers[name];
      gone.push(name);
      removed.push(`provider.${name}`);
    }
  if (data.provider && gone.length && !Object.keys(providers).length) delete data.provider;
  for (const key of ["model", "small_model"])
    if (gone.some((name) => (data[key] ?? "").startsWith(`${name}/`))) {
      removed.push(`${key} (${data[key]})`);
      delete data[key];
    }
  const mcp = data.mcp && typeof data.mcp === "object" ? data.mcp : {};
  for (const [name, server] of Object.entries(mcp))
    if (mcpIsBifrost(server)) {
      delete mcp[name];
      removed.push(`mcp.${name}`);
    }
  if (data.mcp && !Object.keys(mcp).length && removed.some((r) => r.startsWith("mcp."))) delete data.mcp;
  return removed;
}

// Pi files that point at Bifrost: providers in models.json, then everything that refers to them.
function cleanPi() {
  const out = [];
  const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
  const models = readJson(path.join(PI_DIR, "models.json"));
  const gone = [];
  if (models?.providers) {
    for (const [name, p] of Object.entries(models.providers))
      if (HOST.test(p?.baseUrl ?? "")) {
        delete models.providers[name];
        gone.push(name);
      }
    if (gone.length) out.push([path.join(PI_DIR, "models.json"), json(models), gone.map((n) => `- providers.${n}`)]);
  }
  // The setup always uses the name "bifrost", so settings left by an earlier run still match without models.json.
  const names = new Set(gone);
  if (!models?.providers?.bifrost) names.add("bifrost");
  const ofBifrost = (id) => [...names].some((n) => String(id).startsWith(`${n}/`));
  const settings = readJson(path.join(PI_DIR, "settings.json"));
  if (settings) {
    const removed = [];
    if (names.has(settings.defaultProvider)) {
      removed.push(`- defaultProvider (${settings.defaultProvider})`);
      if ("defaultModel" in settings) removed.push(`- defaultModel (${settings.defaultModel})`);
      delete settings.defaultProvider;
      delete settings.defaultModel;
    }
    if (Array.isArray(settings.enabledModels)) {
      const kept = settings.enabledModels.filter((m) => !ofBifrost(m));
      if (kept.length !== settings.enabledModels.length) {
        removed.push("- enabledModels entries for Bifrost");
        if (kept.length) settings.enabledModels = kept;
        else delete settings.enabledModels;
      }
    }
    if (settings.modelThinkingLevels && typeof settings.modelThinkingLevels === "object") {
      const kept = Object.fromEntries(Object.entries(settings.modelThinkingLevels).filter(([m]) => !ofBifrost(m)));
      if (Object.keys(kept).length !== Object.keys(settings.modelThinkingLevels).length) {
        removed.push("- modelThinkingLevels entries for Bifrost");
        if (Object.keys(kept).length) settings.modelThinkingLevels = kept;
        else delete settings.modelThinkingLevels;
      }
    }
    if (removed.length) out.push([path.join(PI_DIR, "settings.json"), json(settings), removed]);
  }
  const auth = readJson(path.join(PI_DIR, "auth.json"));
  if (auth) {
    const keys = Object.keys(auth).filter((k) => names.has(k) || TOKEN.test(JSON.stringify(auth[k])));
    for (const k of keys) delete auth[k];
    if (keys.length) out.push([path.join(PI_DIR, "auth.json"), json(auth), keys.map((k) => `- ${k} (stored key)`)]);
  }
  for (const p of [path.join(PI_DIR, "mcp.json"), CURSOR_MCP]) {
    const mcp = readJson(p);
    const names = Object.keys(mcp?.mcpServers ?? {}).filter((n) => mcpIsBifrost(mcp.mcpServers[n]));
    for (const n of names) delete mcp.mcpServers[n];
    if (names.length) out.push([p, json(mcp), names.map((n) => `- mcpServers.${n}`)]);
  }
  return out;
}

function claudeMcpEntries(state) {
  const entries = [];
  for (const [name, server] of Object.entries(state?.mcpServers ?? {}))
    if (mcpIsBifrost(server)) entries.push({ scope: "user", name });
  for (const [project, cfg] of Object.entries(state?.projects ?? {}))
    for (const [name, server] of Object.entries(cfg?.mcpServers ?? {}))
      if (mcpIsBifrost(server)) entries.push({ scope: "local", project, name });
  return entries;
}

// ---------- keychain ----------

const keychainArgs = () => (KEYCHAIN ? [KEYCHAIN] : []);

// Counts items without reading their secrets, so macOS shows no access prompt.
function keychainCount(service) {
  if (!KEYCHAIN) {
    const dump = run(["/usr/bin/security", "dump-keychain"]);
    return (dump.stdout.match(new RegExp(`"svce"<blob>="${service}"`, "g")) || []).length;
  }
  return run(["/usr/bin/security", "find-generic-password", "-s", service, ...keychainArgs()]).code === 0 ? 1 : 0;
}

// ---------- plan ----------

function plan() {
  const files = [];
  const add = (p, after, details) => files.push({ path: p, before: readText(p), after, details });

  const fishConf = fs.existsSync(FISH_CONF_D)
    ? fs.readdirSync(FISH_CONF_D).filter((f) => f.endsWith(".fish")).sort().map((f) => path.join(".config/fish/conf.d", f))
    : [];
  for (const f of [...SHELL_FILES, ...fishConf]) {
    const p = path.join(HOME, f);
    const before = readText(p);
    if (before === null) continue;
    const after = cleanShell(before);
    if (after === before) continue;
    const kept = new Set(splitLines(after));
    add(p, after.trim() ? after : null, splitLines(before).filter((l) => !kept.has(l)).map((l) => `- ${l}`));
  }

  const settings = readJson(CLAUDE_SETTINGS);
  if (settings) {
    const removed = cleanClaudeSettings(settings);
    if (removed.length) add(CLAUDE_SETTINGS, `${JSON.stringify(settings, null, 2)}\n`, removed.map((r) => `- ${r}`));
  }

  const codexText = readText(CODEX_CONFIG);
  if (codexText !== null) {
    const { text, tables } = cleanCodexToml(codexText);
    if (text !== codexText) {
      const kept = new Set(splitLines(text));
      add(CODEX_CONFIG, text, [
        ...tables.map((t) => `- [${t}]`),
        ...splitLines(codexText).filter((l) => !kept.has(l) && !/^\s*\[/.test(l)).map((l) => `- ${l}`),
      ]);
    }
  }

  const codexAuth = readJson(CODEX_AUTH);
  if (codexAuth) {
    const keys = Object.keys(codexAuth).filter((k) => typeof codexAuth[k] === "string" && TOKEN.test(codexAuth[k]));
    for (const k of keys) delete codexAuth[k];
    if (keys.length)
      add(CODEX_AUTH, Object.keys(codexAuth).length ? `${JSON.stringify(codexAuth, null, 2)}\n` : null, keys.map((k) => `- ${k}`));
  }

  for (const p of [OPENCODE_CONFIG, OPENCODE_JSONC]) {
    const opencode = readJson(p);
    if (!opencode) continue;
    const removed = cleanOpencode(opencode);
    if (p === OPENCODE_JSONC && removed.length) removed.push("(comments in this file are lost; the backup keeps them)");
    if (removed.length) add(p, `${JSON.stringify(opencode, null, 2)}\n`, removed.map((r) => (r.startsWith("(") ? r : `- ${r}`)));
  }
  const service = readJson(OPENCODE_SERVICE);
  if (service?.env && typeof service.env === "object") {
    const keys = Object.keys(service.env).filter((k) => /^BIFROST_/.test(k) || TOKEN.test(String(service.env[k])));
    for (const k of keys) delete service.env[k];
    if (keys.length && !Object.keys(service.env).length) delete service.env;
    // Only key names in the plan: the file also holds the service password.
    if (keys.length) add(OPENCODE_SERVICE, `${JSON.stringify(service, null, 2)}\n`, keys.map((k) => `- env.${k}`));
  }
  for (const [p, text, details] of cleanPi()) add(p, text, details);


  const mcp = claudeMcpEntries(readJson(CLAUDE_STATE));

  let contexts = [];
  try {
    contexts = (JSON.parse(fs.readFileSync(path.join(BIFROST_DIR, "state.json"), "utf8")).profiles || []).map((p) => p.id);
  } catch {}
  const logout = fs.existsSync(BIFROST_BIN) ? contexts : [];

  const keychain = KEYCHAIN_SERVICES.map((s) => ({ service: s, count: keychainCount(s) })).filter((k) => k.count);

  const dirs = [];
  if (fs.existsSync(BIFROST_DIR)) dirs.push(BIFROST_DIR);
  if ((readText(path.join(OPENCODE_PLUGIN_DIR, "server.js")) ?? "").startsWith("// Generated by bifrost-setup.mjs"))
    dirs.push(OPENCODE_PLUGIN_DIR);
  const npx = path.join(HOME, ".npm/_npx");
  for (const d of fs.existsSync(npx) ? fs.readdirSync(npx).sort() : []) {
    const pkg = readText(path.join(npx, d, "package.json")) ?? "";
    if (pkg.includes('"@maximhq/bifrost-cli"')) dirs.push(path.join(npx, d));
  }

  const launchd = ENV_VARS.filter((v) => run(["launchctl", "getenv", v]).stdout.trim());

  const oldBackups = [];
  const piFiles = ["models.json", "settings.json", "auth.json", "mcp.json"].map((f) => path.join(PI_DIR, f));
  for (const p of [...SHELL_FILES.map((f) => path.join(HOME, f)), CLAUDE_SETTINGS, CODEX_CONFIG, OPENCODE_CONFIG, OPENCODE_JSONC, OPENCODE_SERVICE, ...piFiles]) {
    const dir = path.dirname(p);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).sort())
      if (f.startsWith(`${path.basename(p)}.bak-`) && MENTION.test(readText(path.join(dir, f)) ?? "")) oldBackups.push(path.join(dir, f));
  }

  return { files, mcp, logout, keychain, dirs, launchd, oldBackups };
}

function printPlan(p, args) {
  section("Config files");
  if (!p.files.length && !p.mcp.length) say(`${GREEN}✓ No Bifrost settings in config files${RESET}`);
  for (const f of p.files) {
    say(`${tilde(f.path)}${f.after === null ? "  (deleted: nothing else is left in it)" : ""}`);
    for (const d of f.details) say(`  ${RED}${redact(d)}${RESET}`);
  }
  for (const m of p.mcp)
    say(`Claude Code MCP server '${m.name}' (${m.scope === "user" ? "user scope" : `local scope, ${tilde(m.project)}`})`);

  section("Bifrost CLI and credentials");
  const none = !p.logout.length && !p.keychain.length && !p.dirs.length && !p.launchd.length;
  if (none) say(`${GREEN}✓ Nothing left${RESET}`);
  for (const c of p.logout) say(`Sign out of Bifrost CLI context '${c}'`);
  for (const k of p.keychain) say(`Delete ${k.count} keychain item(s) for service '${k.service}'`);
  for (const d of p.dirs) say(`Delete ${tilde(d)}`);
  for (const v of p.launchd) say(`Unset ${v} in launchd`);

  if (p.oldBackups.length) {
    section(`Old backups that mention Bifrost${args.removeOldBackups ? "" : " (kept; add --remove-old-backups to delete)"}`);
    for (const b of p.oldBackups) say(tilde(b));
  }
}

// ---------- apply ----------

function step(label, fn) {
  try {
    const ok = fn();
    if (ok === false) throw new Error("failed");
    say(`${GREEN}✓${RESET} ${label}`);
  } catch (e) {
    failures.push(label);
    say(`${RED}✗ ${label}: ${e.message}${RESET}`);
  }
}

function writeAtomic(p, text) {
  const mode = fs.statSync(p).mode & 0o777;
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.tmp-${STAMP}`);
  fs.writeFileSync(tmp, text);
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, p);
}

function backup(p) {
  const target = path.join(BACKUP_DIR, path.relative(HOME, p));
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.cpSync(p, target, { recursive: true, filter: (src) => !src.startsWith(path.join(BIFROST_DIR, "bin")) });
}

// Codex reads the new config in a scratch home, so a broken file never replaces a working one.
function codexAccepts(text) {
  if (!which("codex")) return true;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-uninstall-"));
  try {
    fs.writeFileSync(path.join(scratch, "config.toml"), text);
    const r = spawnSync("codex", ["mcp", "list"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CODEX_HOME: scratch },
    });
    return r.status === 0;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function removeClaudeMcp(entry) {
  const label = `Removed Claude Code MCP server '${entry.name}' (${entry.scope === "user" ? "user scope" : tilde(entry.project)})`;
  step(label, () => {
    const cwd = entry.scope === "user" ? HOME : entry.project;
    if (which("claude") && fs.existsSync(cwd)) run(["claude", "mcp", "remove", entry.name, "-s", entry.scope], { cwd });
    const state = JSON.parse(fs.readFileSync(CLAUDE_STATE, "utf8"));
    const servers = entry.scope === "user" ? state.mcpServers : state.projects?.[entry.project]?.mcpServers;
    // Fallback when the claude CLI is missing or the project folder no longer exists.
    if (servers && entry.name in servers) {
      delete servers[entry.name];
      writeAtomic(CLAUDE_STATE, `${JSON.stringify(state, null, 2)}\n`);
    }
  });
}

function apply(p, args) {
  section("Removing");
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  for (const f of p.files) backup(f.path);
  if (p.mcp.length) backup(CLAUDE_STATE);
  if (fs.existsSync(BIFROST_DIR)) backup(BIFROST_DIR);
  if (p.dirs.includes(OPENCODE_PLUGIN_DIR)) backup(OPENCODE_PLUGIN_DIR);

  // Sign out first: it needs the CLI binary and its keychain items.
  for (const c of p.logout)
    step(`Signed out of Bifrost CLI context '${c}'`, () => run([BIFROST_BIN, "--context", c, "auth", "logout"]).code === 0);

  for (const m of p.mcp) removeClaudeMcp(m);

  for (const f of p.files) {
    if (f.path === CODEX_CONFIG && f.after !== null && !codexAccepts(f.after)) {
      failures.push(tilde(f.path));
      say(`${RED}✗ ${tilde(f.path)}: Codex cannot read the cleaned file. It is unchanged; clean it by hand.${RESET}`);
      continue;
    }
    step(`${f.after === null ? "Deleted" : "Cleaned"} ${tilde(f.path)}`, () =>
      f.after === null ? fs.rmSync(f.path) : writeAtomic(f.path, f.after),
    );
  }

  for (const k of p.keychain)
    step(`Deleted keychain items for '${k.service}'`, () => {
      for (let i = 0; i < 100; i++)
        if (run(["/usr/bin/security", "delete-generic-password", "-s", k.service, ...keychainArgs()]).code !== 0) break;
      return keychainCount(k.service) === 0;
    });

  for (const d of p.dirs) step(`Deleted ${tilde(d)}`, () => fs.rmSync(d, { recursive: true, force: true }));
  for (const v of p.launchd) step(`Unset ${v} in launchd`, () => run(["launchctl", "unsetenv", v]).code === 0);
  if (args.removeOldBackups) for (const b of p.oldBackups) step(`Deleted ${tilde(b)}`, () => fs.rmSync(b));
}

function readAnswer() {
  const piped = /\[eval\d*\]$/.test(import.meta.url);
  let fd = 0;
  if (piped) {
    try {
      fd = fs.openSync("/dev/tty", "r");
    } catch {
      die("No terminal is available for the confirmation. Add --yes, or run the command in a terminal.");
    }
  }
  const byte = Buffer.alloc(1);
  const bytes = [];
  for (;;) {
    let n = 0;
    try {
      n = fs.readSync(fd, byte, 0, 1, null);
    } catch (e) {
      if (e.code === "EAGAIN") {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        continue;
      }
      break;
    }
    if (n === 0 || byte[0] === 0x0a) break;
    bytes.push(byte[0]);
  }
  return Buffer.from(bytes).toString("utf8").trim().toLowerCase();
}

function printNextSteps() {
  section("Next steps");
  say("  1. Open a new terminal. Shells that are open now still have $BIFROST_TOKEN; run: unset BIFROST_TOKEN BIFROST_VK");
  say("  2. Run: opencode service restart");
  say("  3. Quit and reopen Conductor, so it reads the new environment.");
  say("  4. Claude Code: running sessions lose access. Start claude and run /login to use your claude.ai account.");
  say("  5. Codex: run 'codex login' if Codex asks for a sign-in.");
  say("  6. Cursor app settings are not changed. If you set them up for Bifrost, turn off Override OpenAI Base URL in Settings > Models.");
  say("     Claude Desktop is not changed. Choose the Anthropic sign-in on its sign-in screen to leave gateway mode.");
  say("  7. If you used a virtual key, revoke it in the Bifrost dashboard.");
  say(`  Copies of the changed files: ${tilde(BACKUP_DIR)}`);
}

function main() {
  if (process.platform !== "darwin") die("This script supports macOS only.");
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        "dry-run": { type: "boolean" }, yes: { type: "boolean", short: "y" },
        "remove-old-backups": { type: "boolean" }, help: { type: "boolean", short: "h" },
      },
    }).values;
  } catch (e) {
    die(`${e.message}\n\n${USAGE}`);
  }
  if (parsed.help) return say(USAGE);
  const args = { dryRun: Boolean(parsed["dry-run"]), yes: Boolean(parsed.yes), removeOldBackups: Boolean(parsed["remove-old-backups"]) };

  say(`${BOLD}Bifrost uninstall${RESET}${args.dryRun ? "  (dry run)" : ""}`);
  const p = plan();
  printPlan(p, args);
  const work = p.files.length + p.mcp.length + p.logout.length + p.keychain.length + p.dirs.length + p.launchd.length +
    (args.removeOldBackups ? p.oldBackups.length : 0);
  if (!work) {
    say(`\n${GREEN}Nothing to remove.${RESET}`);
    return;
  }
  if (args.dryRun) {
    say(`\n${DIM}Dry run: nothing was changed.${RESET}`);
    return;
  }
  if (!args.yes) {
    write("\nRemove all of this? Claude Code sessions that use Bifrost stop working. [y/N] ");
    if (!["y", "yes"].includes(readAnswer())) {
      say("Cancelled. Nothing was changed.");
      return;
    }
  }
  apply(p, args);
  if (failures.length) warn(`${failures.length} step(s) failed. See the lines marked ✗.`);
  printNextSteps();
  if (failures.length) process.exit(1);
}

main();

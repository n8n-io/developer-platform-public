# Bifrost setup for coding agents

This script sets up Claude Code, Codex, OpenCode, and Pi on macOS to send their requests through the n8n Bifrost gateway (`https://bifrost.n8n.cloud`). Conductor uses the same configuration files, so its agents also use Bifrost.

## Requirements

- macOS
- Node.js 18 or later
- Access to the n8n Bifrost gateway

## Run the script

```bash
curl -fsSL https://raw.githubusercontent.com/n8n-io/developer-platform-public/main/bifrost-setup/bifrost-setup.mjs | node --input-type=module
```

To give options, add `-` and the options after `node --input-type=module`:

```bash
curl -fsSL https://raw.githubusercontent.com/n8n-io/developer-platform-public/main/bifrost-setup/bifrost-setup.mjs | node --input-type=module - --dry-run
```

Keep `--input-type=module`. Some Node.js versions need it to run the script from a pipe. When the script comes from a pipe, it reads your answers from the terminal. If no terminal is available, the script stops. Only `--dry-run` runs without a terminal.

You can also download the script and run it:

```bash
curl -fsSLo bifrost-setup.mjs https://raw.githubusercontent.com/n8n-io/developer-platform-public/main/bifrost-setup/bifrost-setup.mjs
node bifrost-setup.mjs
```

| Option | Description |
| --- | --- |
| `--auth oauth` | Sign in with SSO through the Bifrost CLI. This is the recommended method. |
| `--auth key` | Use a virtual key from the macOS Keychain. Use this method only on machines without browser sign-in. |
| `--dry-run` | Show the changes. Do not write files. |
| `--help` | Show the options. |

If you do not give `--auth`, the script asks you which method to use. Press Enter to select SSO.

## Sign-in methods

- **SSO (recommended).** The script offers to install or update the Bifrost CLI. Then it adds a CLI context for `bifrost.n8n.cloud` and opens the browser sign-in if necessary. The agents get a short-lived token from `bifrost auth print-token`. Bifrost applies your access profile to each request.
- **Virtual key.** The script stores the key in the macOS Keychain. The agents read it with `security find-generic-password`.

No configuration file contains the token or the key. The files contain only the command that gets the credential.

## Changes

| Tool | Change | Optional Bifrost MCP server |
| --- | --- | --- |
| OpenCode | Adds a `bifrost` provider with the models that Bifrost makes available to you. Sets `model` and `small_model` if they are missing. Adds the plugin `~/.config/opencode/plugins/bifrost-auth`, which gets a current credential for each request, so OpenCode needs no environment variable and works with every shell. The plugin uses an OpenCode API that has no documentation, so after the setup the script sends one short request through OpenCode and reports if it fails. If a future OpenCode version does not load the plugin, a set `BIFROST_TOKEN` still works as a fallback. Removes old Bifrost variables from `~/.config/opencode/service.json`. Also edits `opencode.jsonc`, but its comments are lost (the backup keeps them). | `mcp.bifrost`; the plugin adds the credential |
| Claude Code | Sets `apiKeyHelper` and `ANTHROPIC_BASE_URL` in `~/.claude/settings.json`. Does not set a model. Offers to add your MCP servers in user scope, so they load in all projects (see [Claude Code MCP servers](#claude-code-mcp-servers)). | User-scope server with a `headersHelper` |
| Pi | Adds a `bifrost` provider to `~/.pi/agent/models.json` with the models that Bifrost makes available to you. Its `apiKey` is a `!command`, so Pi gets a current token for each request. Sets `defaultProvider` and `defaultModel` in `settings.json` if they do not point to an available Bifrost model. Removes a Bifrost key that `bifrost configure` stored in plain text in `auth.json`, because that key has priority. | `mcpServers.bifrost` in `~/.pi/agent/mcp.json` |
| Codex | Adds a `bifrost` provider to `~/.codex/config.toml` with an auth command, so Codex gets a new token when the old token expires. | `[mcp_servers.bifrost]` with `http_headers_helper` |
| Cursor | No change. Cursor keeps its model settings in the app. The script shows the manual steps. | None |
| Claude Desktop | No change. The script shows a link to the manual setup guide. | None |

The Bifrost MCP server gives the agents read-only tools for the internal n8n instance.

## Safety

- Before each change, the script shows a diff and asks for approval. Press Enter to approve, or type `n` to skip the change. If the script cannot read an answer, for example because standard input is closed, it skips the change.
- Before the script writes a file, it makes a `.bak-<timestamp>` copy.
- The script keeps your other settings, custom model names, and model selections.
- Before the script writes `~/.codex/config.toml`, Codex reads the new file. If Codex cannot read it, the script does not write it.
- You can run the script again. It does not change files that are already correct. A new run also adds new models to OpenCode and Pi.

## Cursor

Cursor cannot use SSO. Its API key field takes a fixed key, and the Bifrost route for Cursor accepts only a virtual key. To use Cursor with Bifrost:

1. Get a virtual key at `https://bifrost.n8n.cloud/workspace/governance/virtual-keys`.
2. In Cursor, open **Settings > Models**.
3. Enter the virtual key in **OpenAI API Key**.
4. Turn on **Override OpenAI Base URL** and enter `https://bifrost.n8n.cloud/cursor`.
5. Add Bifrost models in the `provider/model` format, for example `openai/gpt-6.1-sol`.

The base URL applies to all OpenAI models in Cursor. Keep the key only in Cursor. Do not put it in a file.

## After the run

1. Run `opencode service restart`, so that OpenCode loads the plugin.
2. Quit and open Conductor again.
3. Do the checks that the script shows at the end.

No tool needs an environment variable, so the setup works the same in zsh, bash, and fish. If an earlier version of the script added a `BIFROST_TOKEN` block to `~/.zprofile`, the script offers to remove that block. It does not change other shell lines.

## Claude Code MCP servers

With Bifrost, MCP servers can seem to disappear from Claude Code for two reasons:

- The claude.ai connectors (for example Linear and Notion) stop loading, because Claude Code loads them only with a claude.ai login.
- `claude mcp add` saves a server in **local** scope by default. A local server loads only in the project where you ran the command. Conductor workspaces of the same repository share it, but other repositories and folders do not get it.

Before the script changes the Claude Code settings, it lists these MCP servers:

- Remote servers in local scope in `~/.claude.json`. It does not list loopback servers (`localhost`, `127.x.x.x`), stdio servers, or servers that have different settings in different projects.
- Connected claude.ai connectors, if Claude Code uses your claude.ai login. It does not list connectors that Anthropic hosts.

It does not list a server if a user-scope server has the same name or the same settings, or, for a connector, the same URL. A connector whose URL ends in `/sse` is added with the SSE transport. You choose which of the listed servers to add in user scope with `claude mcp add-json -s user`: type `a` for all, or their numbers, such as `1,3`. Enter adds none, because some local servers belong to one project on purpose. The script does not change the local-scope entries. Before it adds a server, it copies `~/.claude.json` to a `.bak` file.

A server that is copied from local scope to user scope keeps its sign-in. A server for a connector is new, so it can ask you to sign in once: run `/mcp` in Claude Code.

To add an MCP server for all projects yourself, use `claude mcp add -s user ...`.

## Known limits

- When Claude Code uses Bifrost, the claude.ai connectors of your organization do not load in Claude Code. The script can add most of them as MCP servers (see below). Connectors that Anthropic hosts, such as Gmail and Google Drive, have no replacement. To get them back, remove `apiKeyHelper` from `~/.claude/settings.json` and run `/login`.
- The OpenCode plugin gets a new token every 5 minutes without blocking OpenCode. After a failure, it waits 30 seconds before it tries again. It reconnects the Bifrost MCP server when the token changes, or when a token becomes available after a failure. If OpenCode shows an authentication error, run `opencode service restart`.
- The first call to an MCP tool can return a sign-in link for the n8n instance. Open the link, sign in, and try again.

## Uninstall

`bifrost-uninstall.mjs` removes the Bifrost setup from your Mac. It removes the changes of `bifrost-setup.mjs`, of `bifrost configure`, and of the earlier manual setup guide.

```bash
curl -fsSL https://raw.githubusercontent.com/n8n-io/developer-platform-public/main/bifrost-setup/bifrost-uninstall.mjs | node --input-type=module - --dry-run
curl -fsSL https://raw.githubusercontent.com/n8n-io/developer-platform-public/main/bifrost-setup/bifrost-uninstall.mjs | node --input-type=module
```

Run the script in a terminal, not in a Claude Code or Conductor session that uses Bifrost. That session stops working while the script runs.

| Option | Description |
| --- | --- |
| `--dry-run` | Show what the script removes. Do not change anything. |
| `--yes` | Do not ask for confirmation. |
| `--remove-old-backups` | Also delete the `.bak-<timestamp>` copies of the config files that mention Bifrost. |

The script shows all changes and asks one time before it removes them. The default answer is no. It removes only entries that point to `bifrost.n8n.cloud`, to the Bifrost CLI in `~/.bifrost/bin`, to `BIFROST_TOKEN` or `BIFROST_VK`, or to the `bifrost-vk` Keychain item:

- The Bifrost lines in the shell files: `~/.zprofile`, `~/.zshrc`, other zsh and bash files, `~/.config/fish/config.fish`, and `~/.config/fish/conf.d/*.fish`.
- The Bifrost settings in `~/.claude/settings.json`, `~/.codex/config.toml`, `~/.codex/auth.json`, `~/.config/opencode/opencode.json`, and the Pi files in `~/.pi/agent/`.
- The Bifrost MCP servers of Claude Code, Codex, OpenCode, Pi, and Cursor (`~/.cursor/mcp.json`). The script does not change the Cursor app settings. Turn off **Override OpenAI Base URL** in Cursor yourself.
- The Bifrost CLI: it signs out, deletes the `bifrost-cli` and `bifrost-vk` Keychain items, and deletes `~/.bifrost`.

Before it changes a file, the script copies the file to `~/.bifrost-uninstall-backup-<timestamp>/`. You can run the script again. If there is nothing to remove, it changes nothing.

It also deletes the OpenCode plugin `~/.config/opencode/plugins/bifrost-auth`, cleans `opencode.jsonc` (comments are lost; the backup keeps them), and removes Bifrost variables from `~/.config/opencode/service.json`.

After the script runs, open a new terminal, run `opencode service restart`, and quit and open Conductor again. To use Claude Code with your claude.ai account, run `claude` and then `/login`.

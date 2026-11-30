# Bifrost setup for coding agents

This script sets up Claude Code, Codex, and OpenCode on macOS to send their requests through the n8n Bifrost gateway (`https://bifrost.n8n.cloud`). Conductor uses the same configuration files, so its agents also use Bifrost.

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
| OpenCode | Adds a `bifrost` provider with the models that Bifrost makes available to you. Sets `model` and `small_model` if they are missing. Exports `BIFROST_TOKEN` from `~/.zprofile`, because OpenCode can read the credential only from an environment variable. | `mcp.bifrost` |
| Claude Code | Sets `apiKeyHelper` and `ANTHROPIC_BASE_URL` in `~/.claude/settings.json`. Does not set a model. | User-scope server with a `headersHelper` |
| Codex | Adds a `bifrost` provider to `~/.codex/config.toml` with an auth command, so Codex gets a new token when the old token expires. | `[mcp_servers.bifrost]` with `http_headers_helper` |
| Claude Desktop | No change. The script shows a link to the manual setup guide. | None |

The Bifrost MCP server gives the agents read-only tools for the internal n8n instance.

## Safety

- Before each change, the script shows a diff and asks for approval. Press Enter to approve, or type `n` to skip the change. If the script cannot read an answer, for example because standard input is closed, it skips the change.
- Before the script writes a file, it makes a `.bak-<timestamp>` copy.
- The script keeps your other settings, custom model names, and model selections.
- Before the script writes `~/.codex/config.toml`, Codex reads the new file. If Codex cannot read it, the script does not write it.
- You can run the script again. It does not change files that are already correct. A new run also adds new models to OpenCode.

## After the run

1. Open a new terminal, so that `~/.zprofile` runs.
2. Run `opencode service restart`. The OpenCode service keeps its old environment until it restarts.
3. Quit and open Conductor again, so that it gets the new environment.
4. Do the checks that the script shows at the end.

## Known limits

- When Claude Code uses Bifrost, the claude.ai connectors of your organization do not load in Claude Code. To get them back, remove `apiKeyHelper` from `~/.claude/settings.json` and run `/login`.
- OpenCode reads the SSO token one time, when it starts. If OpenCode shows an authentication error, open a new terminal and run `opencode service restart`.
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

- The Bifrost lines in the shell files, for example `~/.zprofile` and `~/.zshrc`.
- The Bifrost settings in `~/.claude/settings.json`, `~/.codex/config.toml`, `~/.codex/auth.json`, and `~/.config/opencode/opencode.json`.
- The Bifrost MCP servers of Claude Code, Codex, and OpenCode.
- The Bifrost CLI: it signs out, deletes the `bifrost-cli` and `bifrost-vk` Keychain items, and deletes `~/.bifrost`.

Before it changes a file, the script copies the file to `~/.bifrost-uninstall-backup-<timestamp>/`. You can run the script again. If there is nothing to remove, it changes nothing.

After the script runs, open a new terminal, run `opencode service restart`, and quit and open Conductor again. To use Claude Code with your claude.ai account, run `claude` and then `/login`.

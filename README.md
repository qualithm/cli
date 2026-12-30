# CLI

<!-- Uncomment after the first release -->
<!--
[![CI](https://github.com/qualithm/cli/actions/workflows/ci.yaml/badge.svg)](https://github.com/qualithm/cli/actions/workflows/ci.yaml)
[![codecov](https://codecov.io/gh/qualithm/cli/graph/badge.svg)](https://codecov.io/gh/qualithm/cli)
[![npm](https://img.shields.io/npm/v/@qualithm/cli)](https://www.npmjs.com/package/@qualithm/cli)
-->

CLI and MCP server for managing devices and teams on Qualithm. The `qualithm` command runs each
operation in a terminal, and `qualithm mcp` serves the same operations to an agent.

## Features

- One tool set for people and agents: every command runs the same operation as its MCP tool.
- `--json` prints one envelope line, `{ok, code?, message?, dryRun?, action?, data?}`, with stable
  codes and exit codes; an API error keeps the API's own code.
- `--dry-run` on every change reports the request it would send, without sending it.
- `qualithm mcp` serves every tool over stdio; `qualithm agents connect` adds it to Claude and
  Codex.

## Installation

```bash
curl -fsSL https://qualithm.com/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://qualithm.com/install.ps1 | iex
```

Either script installs one self-contained binary to `~/.qualithm/bin`, checked against the npm
registry's sha512. Set `QUALITHM_VERSION` to install a version other than the latest. With Node.js,
npm installs the same binary for your platform:

```bash
npm install --global @qualithm/cli
```

`qualithm upgrade` replaces a script-installed binary with the latest release; an npm install
upgrades through npm.

## Quick Start

```bash
qualithm login
qualithm device list
```

## Sign in

`qualithm login` opens your browser, where you approve the CLI for one team and pick its role. The
sign-in stays in this computer's keychain (the macOS keychain, the Secret Service on Linux, or
Windows Credential Manager), never in a file, and renews itself while you use it. After 30 days
unused, log in again.

```bash
qualithm login                  # approve in the browser
qualithm login --role viewer    # cap the sign-in below your own role
qualithm login --no-browser     # print the link instead of opening it
qualithm whoami                 # the team and role in use
qualithm logout                 # revoke the sign-in and remove it from the keychain
```

`--url` or `QUALITHM_API_URL` picks the API; each API keeps its own sign-in. With `--json`, `login`
and `whoami` report only the team and role, never a token.

Your agent uses the same sign-in: `qualithm mcp` reads it from the keychain, so no agent config
holds a token. Run `qualithm login` once, then `qualithm agents connect`.

For CI and scripts, where no browser can approve, create an API token in the app, on your team page,
and set it as `QUALITHM_API_TOKEN`. When set, it takes precedence over the sign-in.

## Usage

### Commands

```bash
qualithm token list --json
qualithm token revoke <token-id> --dry-run
qualithm help        # common tasks
qualithm help all    # every command
```

Every verb takes `--url`, `--token`, `--team`, `--json` and `--dry-run`, before or after its
arguments. `--team` defaults to the team you signed in to, or the token's team. A result says where
to open it in the app and what to run next; `--json` prints the result alone.

### Save a copy of your team

```bash
qualithm export
```

This writes a new folder, `qualithm-export-<date>`, with one JSON file for each kind of record:
devices, scopes, dashboards, automations and their runs, commands, members, support tickets,
invoices and the audit log. Name the folder yourself with `qualithm export <folder>`. An export
never writes into a folder that already exists, and only you can open what it writes. On Windows,
the folder takes its permissions from the folder it is in.

An export doesn't include device readings or usage in past months yet. It never includes secrets,
deleted items, invoice documents, what Qualithm decided when a device was claimed, or Qualithm's
working records. `manifest.json` lists what the folder holds, what is left out, and anything that
couldn't be read this time. A folder without one is unfinished: delete it and export again.

Keep the folder private: webhook addresses and support messages can hold a key.

### Connect a first device

Plug in a Raspberry Pi Pico 2 W or an ESP32, then:

```bash
qualithm connect
```

It signs you in with your browser if you aren't yet, writes a small starter project in
`my-first-device`, puts it on the board, and waits for its first reading. It asks for the board's
Wi-Fi details when this computer doesn't have them. With no board, `qualithm connect --virtual`
makes this computer the device. To do it all on a computer without the CLI:

```bash
curl -fsSL https://qualithm.com/install.sh | sh -s -- connect
```

Name a folder to use your own project: a `main.py` that is there is used as it is.

### Run a project as a virtual device

A virtual device runs a MicroPython project on this computer, with no board. It claims, connects and
reports as a board does, and counts as a device on your plan. It runs on macOS and Linux; on
Windows, use WSL.

In a project folder whose `main.py` calls `board.start()` from the Qualithm Device SDK:

```bash
qualithm deploy --virtual
```

The first deploy downloads MicroPython and the SDK, claims the device into your team's scope, and
starts it. The device is named after the folder, for example `virtual:my-sensor`. A later deploy
copies only what changed and restarts it, without claiming again. Follow its output, or restart it:

```bash
qualithm board logs --serial virtual:my-sensor -f
```

```bash
qualithm board reset --serial virtual:my-sensor
```

An agent does the same through the `deploy_project` tool with `virtual: true`.

### Use a board with another program

Once Qualithm has read a board's output, it keeps the board's serial port open. To use the board
with another program, such as `mpremote`, `esptool` or a virtual machine, release it first:

```bash
qualithm board release --serial <serial-number>
```

Qualithm closes the port and leaves the board alone. The other `qualithm board` commands refuse the
board until you take it back:

```bash
qualithm board reconnect --serial <serial-number>
```

`qualithm board list` shows each board's serial number. An agent does the same through the
`release_board` and `reconnect_board` tools.

### Share a dashboard and embed it in your site

Create a share link, then name every site that may show it. Browsers refuse the embed on any other
site:

```bash
qualithm dashboard list
qualithm dashboard share <dashboard-id>    # prints the link and the embed code, once
qualithm dashboard embed <dashboard-id> --site https://www.example.com
```

`--site` takes several sites separated by commas, and replaces the whole list. Each one is an exact
address, with no path or wildcard. Sharing again replaces the link: the old link and its embed code
stop working, and the sites stay.

```bash
qualithm dashboard embed <dashboard-id> --clear    # no site can embed it; the link still works
qualithm dashboard unshare <dashboard-id>          # end the link and every embed
```

An agent does the same through the `share_dashboard`, `set_dashboard_embed_sites` and
`unshare_dashboard` tools. [Embed a dashboard](https://docs.qualithm.com/embed-dashboards) has the
plan embedding needs, and what to check when a dashboard doesn't appear.

### Connect your agent

```bash
qualithm agents connect
```

This registers `qualithm mcp` with every agent installed on this computer:

| Agent                         | Where the entry goes                                       |
| ----------------------------- | ---------------------------------------------------------- |
| Claude desktop                | `claude_desktop_config.json`                               |
| Claude Code                   | `claude mcp add --scope user`                              |
| ChatGPT desktop and Codex CLI | `codex mcp add`, or `~/.codex/config.toml` without the CLI |
| VS Code (Copilot)             | the user `mcp.json`, beside VS Code's `settings.json`      |
| Grok Build (formerly Cursor)  | `~/.cursor/mcp.json`                                       |
| Antigravity and its CLI       | `~/.gemini/config/mcp_config.json`                         |
| Kiro                          | `~/.kiro/settings/mcp.json`                                |
| Kimi Code CLI                 | `~/.kimi-code/mcp.json`                                    |
| Copilot CLI                   | `~/.copilot/mcp-config.json`                               |
| Zed                           | `context_servers` in Zed's `settings.json`, comments kept  |

ChatGPT desktop is found on macOS. An older ChatGPT app doesn't read that file, so it is reported as
not installed: update it, then run this again.

Each gets one MCP server named `qualithm` that starts this `qualithm` by its absolute path. No token
is written to any config: the server uses your `qualithm login` sign-in. Running it again changes
nothing; an entry that starts a different `qualithm` is updated. Restart a running agent to load it.
VS Code gets the entry in its default profile; in another profile, add it from the MCP view.

```bash
qualithm agents connect --dry-run    # show the config changes without making them
qualithm agents disconnect           # remove qualithm from every agent
```

With `--json`, `data` holds the server entry and one report per agent, whose `status` is
`not_installed`, `already_connected`, `connected`, `not_connected`, `removed` or `failed`
(`would_connect` or `would_remove` on a dry run), with the `before` and `after` entries. A failed
agent never stops the others; the envelope then has `ok: false` and still carries every report. An
agent does the same through the `connect_agents` and `disconnect_agents` tools.

Every tool that changes something takes `dryRun`.

### Error Handling

Branch on the exit code or the envelope's `code`, never on the message. When the API refuses a
request with its own code, such as `last_owner` or `plan_limit`, the envelope carries that code
unchanged and the exit code follows the response's HTTP status. The codes below are the fallback for
a response without one, and for failures the CLI raises itself:

| Exit | `code`         | Meaning                                  |
| ---- | -------------- | ---------------------------------------- |
| 0    |                | success, including a dry run             |
| 1    | `error`        | the request failed to send               |
| 2    | `usage`        | a bad flag or argument, or not logged in |
| 3    | `auth`         | the credential was refused; log in again |
| 4    | `not_found`    | no such resource                         |
| 5    | `conflict`     | the change conflicts with current state  |
| 6    | `rate_limited` | too many requests; wait and retry        |
| 7    | `api`          | any other API error                      |
| 8    | `unavailable`  | the API is briefly unavailable; retry    |
| 9    | `timeout`      | a wait ran out of time; wait again       |

## API Reference

The package also exports `run` and `buildMcpServer`, for embedding the CLI. Generate the reference
with [TypeDoc](https://typedoc.org/):

```bash
bun run docs
```

## Examples

```bash
qualithm token revoke tok_123 --dry-run --json
```

```json
{
  "ok": true,
  "dryRun": true,
  "action": { "method": "DELETE", "path": "/v1/teams/team_123/api-tokens/tok_123" }
}
```

## Development

### Prerequisites

- [Bun](https://bun.sh/)

### Setup

```bash
bun install
```

### Building

```bash
bun run build
```

### Testing

```bash
bun run test
bun run test:coverage:unit
```

### Route coverage

Every `management` operation in the platform's OpenAPI document needs a tool. Each tool names the
`operationId`s it calls in `operations`; an operation with no tool yet is listed in
`UNTOOLED_OPERATIONS` (`src/tools/index.ts`) with the issue that tracks it. Platform CI runs the
check on the spec it builds:

```bash
bun run route-coverage openapi.json
```

### Linting & Formatting

```bash
bun run lint
bun run format
bun run typecheck
```

## License

Apache-2.0

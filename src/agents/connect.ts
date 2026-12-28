import { execFile } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, posix, resolve, win32 } from "node:path"

import {
  applyEdits,
  format as formatJsonc,
  modify as modifyJsonc,
  parse as parseJsonc,
  type ParseError
} from "jsonc-parser"

import { fillText, textsOf } from "../text.ts"

const texts = textsOf("messages-agents")

/** The name every agent knows the qualithm MCP server by. */
export const SERVER_NAME = "qualithm"

/**
 * The agents `qualithm agents connect` registers with, in the order it reports them. It no longer
 * registers with `gemini-cli`: disconnect removes an entry an earlier release wrote.
 */
export type AgentId =
  | "claude-desktop"
  | "claude-code"
  | "chatgpt-desktop"
  | "codex-cli"
  | "vscode"
  | "cursor"
  | "antigravity"
  | "antigravity-cli"
  | "gemini-cli"
  | "kiro"
  | "kimi-code"
  | "copilot-cli"
  | "zed"

/** How an agent starts the qualithm MCP server. */
export type ServerEntry = {
  command: string
  args: string[]
  /** The names of any environment variables the entry sets; values are never reported. */
  env?: string[]
}

/** What happened, or would happen, to one agent. */
export type AgentStatus =
  | "not_installed"
  | "already_connected"
  | "connected"
  | "would_connect"
  | "not_connected"
  | "removed"
  | "would_remove"
  | "failed"

/** One agent's line in the result. */
export type AgentReport = {
  agent: AgentId
  /** The agent's name, for a person. */
  name: string
  status: AgentStatus
  /** The file that holds the agent's MCP servers. */
  config?: string
  /** The `qualithm` entry before the change; `null` when there was none. */
  before?: ServerEntry | null
  /** The `qualithm` entry after the change; `null` once removed. */
  after?: ServerEntry | null
  /** The agent CLI invocations run, or that would run on a dry run. */
  commands?: string[][]
  /** Set when another agent's registration covers this one: the two share a config file. */
  via?: AgentId
  /** What failed, when `status` is `failed`. */
  error?: string
}

/** What `connect` and `disconnect` return. */
export type AgentsResult = {
  /** The entry each agent gets, named `qualithm`. */
  server: { name: string; command: string; args: string[] }
  agents: AgentReport[]
}

/** What an agent CLI printed and how it exited. */
export type ExecResult = { code: number; stdout: string; stderr: string }

/** The machine the agents live on; tests pass a temporary home and fake executables. */
export type AgentHost = {
  platform: NodeJS.Platform
  /** The home directory the agents' configs live under. */
  home: string
  /** Environment variables: `PATH`, `APPDATA`, `XDG_CONFIG_HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`. */
  env: Readonly<Record<string, string | undefined>>
  /** Folders searched for macOS app bundles. */
  applications: readonly string[]
  /** How the agents start the qualithm MCP server. */
  server: { command: string; args: string[] }
  /** Runs an agent CLI. */
  exec: (file: string, args: readonly string[]) => Promise<ExecResult>
}

/**
 * The command that starts this qualithm binary's MCP server, by absolute path so an agent needs
 * no `PATH`. A script run by Node or Bun names the runtime too, since a desktop app's `PATH` may
 * not reach it.
 *
 * @param execPath - the running executable, `process.execPath`
 * @param script - the script it runs, `process.argv[1]`
 * @returns the command and arguments
 */
export function qualithmServer(
  execPath: string,
  script: string | undefined
): { command: string; args: string[] } {
  const runtime = /^(node|bun)(\.exe)?$/i.test(basename(execPath))
  return runtime && script !== undefined && script !== ""
    ? { command: execPath, args: [resolve(script), "mcp"] }
    : { command: execPath, args: ["mcp"] }
}

/**
 * A path to `execPath` that survives the runtime's upgrades: the first link on `PATH` with the same
 * name that resolves to it, such as Homebrew's `/opt/homebrew/bin/node` for the versioned Cellar
 * binary that `process.execPath` names. Without one, `execPath` itself.
 *
 * @param execPath - the running executable, already resolved
 * @param path - the `PATH` to search
 * @param platform - the OS, which sets the `PATH` separator
 * @param realpath - resolves links; a path it can't resolve is skipped
 * @returns the path to write into an agent's config
 */
export function stableExecutable(
  execPath: string,
  path: string | undefined,
  platform: NodeJS.Platform,
  realpath: (path: string) => string = realpathSync
): string {
  const resolveOrNull = (p: string): string | null => {
    try {
      return realpath(p)
    } catch {
      return null
    }
  }
  const target = resolveOrNull(execPath) ?? execPath
  const paths = platform === "win32" ? win32 : posix
  const name = paths.basename(execPath)
  for (const dir of (path ?? "").split(paths.delimiter)) {
    if (dir === "" || !paths.isAbsolute(dir)) {
      continue
    }
    const candidate = paths.join(dir, name)
    if (candidate !== execPath && resolveOrNull(candidate) === target) {
      return candidate
    }
  }
  return execPath
}

/**
 * Runs a program and collects what it printed, never throwing: a spawn failure exits 1.
 *
 * @param platform - the OS, since Windows runs `.cmd` shims through a shell
 * @returns the runner
 */
export function execRunner(platform: NodeJS.Platform): AgentHost["exec"] {
  return async (file, args) =>
    new Promise((done) => {
      execFile(
        file,
        [...args],
        { timeout: 60_000, windowsHide: true, shell: platform === "win32" },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1
          done({ code, stdout, stderr: stderr === "" ? (error?.message ?? "") : stderr })
        }
      )
    })
}

/**
 * This machine, as the running qualithm binary sees it.
 *
 * @returns the host
 */
export function defaultAgentHost(): AgentHost {
  const home = homedir()
  return {
    platform: process.platform,
    home,
    env: process.env,
    applications: ["/Applications", join(home, "Applications")],
    server: qualithmServer(
      stableExecutable(process.execPath, process.env.PATH, process.platform),
      process.argv[1]
    ),
    exec: execRunner(process.platform)
  }
}

const NAMES: Readonly<Record<AgentId, string>> = {
  "claude-desktop": "Claude desktop",
  "claude-code": "Claude Code",
  "chatgpt-desktop": "ChatGPT desktop",
  "codex-cli": "Codex CLI",
  vscode: "VS Code",
  cursor: "Grok Build",
  antigravity: "Antigravity",
  "antigravity-cli": "Antigravity CLI",
  "gemini-cli": "Gemini CLI",
  kiro: "Kiro",
  "kimi-code": "Kimi Code CLI",
  "copilot-cli": "Copilot CLI",
  zed: "Zed"
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** Finds an executable on the host's `PATH`. */
function which(host: AgentHost, name: string): string | undefined {
  const win = host.platform === "win32"
  const exts = win ? (host.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""]
  for (const dir of (host.env.PATH ?? "").split(win ? ";" : ":")) {
    for (const ext of exts) {
      const path = join(dir, name + ext.toLowerCase())
      if (dir !== "" && isFile(path)) {
        return path
      }
    }
  }
  return undefined
}

function appInstalled(host: AgentHost, bundle: string): boolean {
  return (
    host.platform === "darwin" && host.applications.some((dir) => existsSync(join(dir, bundle)))
  )
}

/** A folder an environment variable names, or `fallback` when it's unset or empty. */
function envDir(host: AgentHost, name: string, fallback: string): string {
  const value = host.env[name]
  return value === undefined || value === "" ? fallback : value
}

/** The mode of the file at `path`, or owner-only when there is none: these files can hold tokens. */
function modeFor(path: string): number {
  const stats = statSync(path, { throwIfNoEntry: false })
  return stats === undefined ? 0o600 : stats.mode & 0o777
}

function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const mode = modeFor(path)
  const temp = `${path}.${String(process.pid)}.${Math.random().toString(36).slice(2)}.tmp`
  writeFileSync(temp, text, { mode: 0o600, flag: "wx" })
  // The umask narrows a mode given at creation, so set it on the finished file.
  chmodSync(temp, mode)
  renameSync(temp, path)
}

function sameEntry(entry: ServerEntry | null, server: AgentsResult["server"]): boolean {
  return (
    entry !== null &&
    entry.command === server.command &&
    entry.args.length === server.args.length &&
    entry.args.every((arg, i) => arg === server.args[i]) &&
    (entry.env === undefined || entry.env.length === 0)
  )
}

/** Reads an MCP server entry from JSON config, reporting env names only. */
function jsonEntry(value: unknown): ServerEntry {
  if (typeof value !== "object" || value === null) {
    return { command: "", args: [] }
  }
  const { command, args, env } = value as { command?: unknown; args?: unknown; env?: unknown }
  const names = typeof env === "object" && env !== null ? Object.keys(env) : []
  return {
    command: typeof command === "string" ? command : "",
    args: Array.isArray(args) ? args.map(String) : [],
    ...(names.length === 0 ? {} : { env: names })
  }
}

type Change = { before: ServerEntry | null; after: ServerEntry | null }

/** The status for a change, or for none. */
function settled(
  target: ServerEntry | null,
  before: ServerEntry | null,
  dryRun: boolean
): AgentStatus {
  if (target === null) {
    return before === null ? "not_connected" : dryRun ? "would_remove" : "removed"
  }
  return dryRun ? "would_connect" : "connected"
}

// Claude desktop, VS Code, Grok Build, Antigravity and its CLI, the Gemini CLI, Kiro, the Kimi Code CLI
// and the Copilot CLI: a JSON file of MCP servers, edited in place.

type JsonAgent = {
  agent:
    | "claude-desktop"
    | "vscode"
    | "cursor"
    | "antigravity"
    | "antigravity-cli"
    | "gemini-cli"
    | "kiro"
    | "kimi-code"
    | "copilot-cli"
  /** The folder whose presence means the agent is installed. */
  dir: (host: AgentHost) => string
  /** The file that holds the agent's MCP servers. */
  config: (host: AgentHost) => string
  /** The key the servers sit under. */
  key: "mcpServers" | "servers"
  /** Fields the agent wants on each entry besides `command` and `args`. */
  extra: Readonly<Record<string, unknown>>
  /** A macOS app bundle that also means the agent is installed. */
  bundle: string
  /** The bundle's name before the app was renamed, for a copy that hasn't updated. */
  oldBundle?: string
  /** Replaces the folder-or-bundle check, for an agent whose folder another agent shares. */
  installed?: (host: AgentHost) => boolean
}

/** The per-user settings folder an Electron app keeps under its name. */
function appSupportDir(host: AgentHost, name: string): string {
  if (host.platform === "darwin") {
    return join(host.home, "Library", "Application Support", name)
  }
  if (host.platform === "win32") {
    return join(host.env.APPDATA ?? join(host.home, "AppData", "Roaming"), name)
  }
  return join(host.env.XDG_CONFIG_HOME ?? join(host.home, ".config"), name)
}

const CLAUDE_DESKTOP: JsonAgent = {
  agent: "claude-desktop",
  dir: (host) => appSupportDir(host, "Claude"),
  config: (host) => join(appSupportDir(host, "Claude"), "claude_desktop_config.json"),
  key: "mcpServers",
  extra: {},
  bundle: "Claude.app"
}

const VSCODE: JsonAgent = {
  agent: "vscode",
  dir: (host) => join(appSupportDir(host, "Code"), "User"),
  config: (host) => join(appSupportDir(host, "Code"), "User", "mcp.json"),
  key: "servers",
  extra: { type: "stdio" },
  bundle: "Visual Studio Code.app"
}

// Cursor became Grok Build on 2026-11-30: the app was renamed, its settings folder was not.
const CURSOR: JsonAgent = {
  agent: "cursor",
  dir: (host) => join(host.home, ".cursor"),
  config: (host) => join(host.home, ".cursor", "mcp.json"),
  key: "mcpServers",
  extra: {},
  bundle: "Grok Build.app",
  oldBundle: "Cursor.app"
}

// Antigravity's app, IDE and CLI share one global file; its own folder under ~/.gemini says it ran.
const ANTIGRAVITY: JsonAgent = {
  agent: "antigravity",
  dir: (host) => join(host.home, ".gemini", "antigravity"),
  config: (host) => join(host.home, ".gemini", "config", "mcp_config.json"),
  key: "mcpServers",
  extra: {},
  bundle: "Antigravity.app"
}

/**
 * Finds an executable on the host's own `PATH`, skipping the Windows folders WSL appends under
 * `/mnt/`: a launcher there runs on Windows and reads Windows' config.
 */
function nativeWhich(host: AgentHost, name: string): string | undefined {
  if (host.platform !== "linux") {
    return which(host, name)
  }
  const PATH = (host.env.PATH ?? "")
    .split(":")
    .filter((dir) => !dir.startsWith("/mnt/"))
    .join(":")
  return which({ ...host, env: { ...host.env, PATH } }, name)
}

// The Antigravity CLI reads Antigravity's file, and is found by its `agy` launcher or by the folder
// it makes on first run.
const ANTIGRAVITY_CLI: JsonAgent = {
  ...ANTIGRAVITY,
  agent: "antigravity-cli",
  dir: (host) => join(host.home, ".gemini", "antigravity-cli"),
  bundle: "",
  installed: (host) =>
    nativeWhich(host, "agy") !== undefined ||
    existsSync(join(host.home, ".gemini", "antigravity-cli"))
}

// Google retired the Gemini CLI for personal accounts on 2026-06-18, so only disconnect uses this,
// to remove an entry an earlier release wrote to its settings file.
const GEMINI_CLI: JsonAgent = {
  agent: "gemini-cli",
  dir: (host) => join(host.home, ".gemini"),
  config: (host) => join(host.home, ".gemini", "settings.json"),
  key: "mcpServers",
  extra: {},
  bundle: "",
  installed: (host) => isFile(join(host.home, ".gemini", "settings.json"))
}

// Kiro's IDE and CLI share one user file under ~/.kiro.
const KIRO: JsonAgent = {
  agent: "kiro",
  dir: (host) => join(host.home, ".kiro"),
  config: (host) => join(host.home, ".kiro", "settings", "mcp.json"),
  key: "mcpServers",
  extra: {},
  bundle: "Kiro.app"
}

function kimiHome(host: AgentHost): string {
  return envDir(host, "KIMI_CODE_HOME", join(host.home, ".kimi-code"))
}

const KIMI_CODE: JsonAgent = {
  agent: "kimi-code",
  dir: kimiHome,
  config: (host) => join(kimiHome(host), "mcp.json"),
  key: "mcpServers",
  extra: {},
  bundle: "",
  // Its folder, made on first run: the older Kimi CLI installs a `kimi` launcher too.
  installed: (host) => existsSync(kimiHome(host))
}

function copilotHome(host: AgentHost): string {
  return envDir(host, "COPILOT_HOME", join(host.home, ".copilot"))
}

// A Copilot CLI entry names its transport and the tools it allows; this one allows them all.
const COPILOT_CLI: JsonAgent = {
  agent: "copilot-cli",
  dir: copilotHome,
  config: (host) => join(copilotHome(host), "mcp-config.json"),
  key: "mcpServers",
  extra: { type: "local", tools: ["*"] },
  bundle: "",
  // Its folder, made on first run: AWS's Copilot CLI installs a `copilot` launcher too.
  installed: (host) => existsSync(copilotHome(host))
}

/**
 * Whether the agent has a settings folder or, on macOS, an app bundle. A `code` or `cursor`
 * launcher on `PATH` doesn't count: in a remote or WSL shell it belongs to an editor that reads
 * another machine's config.
 */
function jsonInstalled(host: AgentHost, spec: JsonAgent): boolean {
  if (spec.installed !== undefined) {
    return spec.installed(host)
  }
  return (
    existsSync(spec.dir(host)) ||
    appInstalled(host, spec.bundle) ||
    (spec.oldBundle !== undefined && appInstalled(host, spec.oldBundle))
  )
}

/** The agent's config as an object, `{}` when there is none, or undefined when it can't be read. */
function readJsonConfig(
  config: string,
  key: JsonAgent["key"]
): Record<string, unknown> | undefined {
  if (!existsSync(config)) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(config, "utf8"))
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined
  }
  const servers = (parsed as Record<string, unknown>)[key]
  return servers === undefined || (typeof servers === "object" && servers !== null)
    ? (parsed as Record<string, unknown>)
    : undefined
}

function jsonAgent(
  host: AgentHost,
  spec: JsonAgent,
  target: ServerEntry | null,
  server: AgentsResult["server"],
  dryRun: boolean
): AgentReport {
  const config = spec.config(host)
  const base = { agent: spec.agent, name: NAMES[spec.agent] }
  if (!jsonInstalled(host, spec)) {
    return { ...base, status: "not_installed" }
  }
  const doc = readJsonConfig(config, spec.key)
  if (doc === undefined) {
    return {
      ...base,
      status: "failed",
      config,
      error: fillText(texts["config-not-json"], {
        agent: NAMES[spec.agent].toLowerCase(),
        path: config
      })
    }
  }
  const servers = (doc[spec.key] as Record<string, unknown> | undefined) ?? {}
  const raw = servers[SERVER_NAME]
  const before = SERVER_NAME in servers ? jsonEntry(raw) : null
  // An entry missing a field the agent needs (the Copilot CLI's `type` and `tools`) is rewritten.
  const ours = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {}
  const complete = Object.keys(spec.extra).every((key) => key in ours)
  if (target !== null && complete && sameEntry(before, server)) {
    return { ...base, status: "already_connected", config, before, after: before }
  }
  if (target === null && before === null) {
    return { ...base, status: "not_connected", config, before: null, after: null }
  }
  if (!dryRun) {
    const others = Object.fromEntries(Object.entries(servers).filter(([k]) => k !== SERVER_NAME))
    const entries =
      target === null
        ? others
        : {
            ...others,
            // Keep the user's own settings on the entry, such as Kiro's autoApprove.
            [SERVER_NAME]: {
              ...spec.extra,
              ...Object.fromEntries(
                Object.entries(ours).filter(([k]) => !["command", "args", "env"].includes(k))
              ),
              command: target.command,
              args: target.args
            }
          }
    writeAtomic(config, `${JSON.stringify({ ...doc, [spec.key]: entries }, null, 2)}\n`)
  }
  return { ...base, status: settled(target, before, dryRun), config, before, after: target }
}

// Zed: MCP servers sit under `context_servers` in its main settings file, which it writes with
// comments, so the entry is edited in place and the rest of the file is left as it was.

function zedDir(host: AgentHost): string {
  if (host.platform === "win32") {
    return join(envDir(host, "APPDATA", join(host.home, "AppData", "Roaming")), "Zed")
  }
  if (host.platform === "linux") {
    return join(envDir(host, "XDG_CONFIG_HOME", join(host.home, ".config")), "zed")
  }
  return join(host.home, ".config", "zed")
}

/** Zed's settings text and its `context_servers`, or undefined when the file can't be read. */
function readZedSettings(
  config: string
): { text: string; servers: Record<string, unknown> } | undefined {
  const text = existsSync(config) ? readFileSync(config, "utf8") : "{}\n"
  const errors: ParseError[] = []
  const doc: unknown = parseJsonc(text, errors, { allowTrailingComma: true })
  if (errors.length > 0 || typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    return undefined
  }
  const servers: unknown = (doc as Record<string, unknown>).context_servers ?? {}
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
    return undefined
  }
  return { text, servers: servers as Record<string, unknown> }
}

/**
 * Zed's settings with the qualithm entry set to `value`, or removed when it's undefined. Only the
 * entry's own text changes: comments and the rest of the file stay as they were.
 */
function editZedSettings(text: string, value: unknown): string {
  if (text.trim() === "{}" && value !== undefined) {
    return `${JSON.stringify({ context_servers: { [SERVER_NAME]: value } }, null, 2)}\n`
  }
  const edits = modifyJsonc(text, ["context_servers", SERVER_NAME], value, {})
  let next = applyEdits(text, edits)
  for (const edit of edits) {
    if (edit.content !== "") {
      const range = { offset: edit.offset, length: edit.content.length }
      next = applyEdits(next, formatJsonc(next, range, { insertSpaces: true, tabSize: 2 }))
    }
  }
  return next
}

function zedAgent(
  host: AgentHost,
  target: ServerEntry | null,
  server: AgentsResult["server"],
  dryRun: boolean
): AgentReport {
  const base = { agent: "zed" as const, name: NAMES.zed }
  const dir = zedDir(host)
  if (!existsSync(dir) && !appInstalled(host, "Zed.app")) {
    return { ...base, status: "not_installed" }
  }
  const config = join(dir, "settings.json")
  const settings = readZedSettings(config)
  if (settings === undefined) {
    return {
      ...base,
      status: "failed",
      config,
      error: fillText(texts["zed-settings-unreadable"], { path: config })
    }
  }
  const { text } = settings
  const raw = settings.servers[SERVER_NAME]
  const before = raw === undefined ? null : jsonEntry(raw)
  if (target !== null && sameEntry(before, server)) {
    return { ...base, status: "already_connected", config, before, after: before }
  }
  if (target === null && before === null) {
    return { ...base, status: "not_connected", config, before: null, after: null }
  }
  if (!dryRun) {
    const ours = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {}
    const value =
      target === null
        ? undefined
        : {
            ...Object.fromEntries(
              Object.entries(ours).filter(([k]) => !["command", "args", "env"].includes(k))
            ),
            command: target.command,
            args: target.args
          }
    writeAtomic(config, editZedSettings(text, value))
  }
  return { ...base, status: settled(target, before, dryRun), config, before, after: target }
}

// Claude Code and the Codex CLI: registered through their own CLIs.

type CliAgent = {
  agent: "claude-code" | "codex-cli"
  bin: string
  config: (host: AgentHost) => string
  read: (config: string) => ServerEntry | null
  add: (target: ServerEntry) => string[]
  remove: string[]
}

function claudeCodeEntry(config: string): ServerEntry | null {
  try {
    const doc = JSON.parse(readFileSync(config, "utf8")) as { mcpServers?: Record<string, unknown> }
    const value = doc.mcpServers?.[SERVER_NAME]
    return value === undefined ? null : jsonEntry(value)
  } catch {
    return null
  }
}

const CLAUDE_CODE: CliAgent = {
  agent: "claude-code",
  bin: "claude",
  config: (host) => join(host.env.CLAUDE_CONFIG_DIR ?? host.home, ".claude.json"),
  read: claudeCodeEntry,
  add: (t) => ["mcp", "add", "--scope", "user", SERVER_NAME, "--", t.command, ...t.args],
  remove: ["mcp", "remove", "--scope", "user", SERVER_NAME]
}

function codexHome(host: AgentHost): string {
  return envDir(host, "CODEX_HOME", join(host.home, ".codex"))
}

const CODEX_CLI: CliAgent = {
  agent: "codex-cli",
  bin: "codex",
  config: (host) => join(codexHome(host), "config.toml"),
  read: (config) => (existsSync(config) ? tomlEntry(readFileSync(config, "utf8")) : null),
  add: (t) => ["mcp", "add", SERVER_NAME, "--", t.command, ...t.args],
  remove: ["mcp", "remove", SERVER_NAME]
}

async function cliAgent(
  host: AgentHost,
  spec: CliAgent,
  target: ServerEntry | null,
  server: AgentsResult["server"],
  dryRun: boolean
): Promise<AgentReport> {
  const base = { agent: spec.agent, name: NAMES[spec.agent] }
  const bin = which(host, spec.bin)
  if (bin === undefined) {
    return { ...base, status: "not_installed" }
  }
  const config = spec.config(host)
  const before = spec.read(config)
  if (target !== null && sameEntry(before, server)) {
    return { ...base, status: "already_connected", config, before, after: before }
  }
  if (target === null && before === null) {
    return { ...base, status: "not_connected", config, before: null, after: null }
  }
  const runs = [
    ...(before === null ? [] : [spec.remove]),
    ...(target === null ? [] : [spec.add(target)])
  ]
  const commands = runs.map((args) => [spec.bin, ...args])
  const change: Change = { before, after: target }
  if (!dryRun) {
    for (const args of runs) {
      const { code, stderr, stdout } = await host.exec(bin, args)
      if (code !== 0) {
        const said = (stderr.trim() || stdout.trim()).split("\n")[0] ?? ""
        const command = `${spec.bin} ${args.slice(0, 2).join(" ")}`
        return {
          ...base,
          status: "failed",
          config,
          ...change,
          after: before,
          commands,
          error:
            said === ""
              ? fillText(texts["agent-command-failed"], { command, code })
              : fillText(texts["agent-command-failed-saying"], { command, code, output: said })
        }
      }
    }
  }
  return { ...base, status: settled(target, before, dryRun), config, ...change, commands }
}

// ChatGPT desktop: the Codex app under a new name, which shares the Codex CLI's config.toml. Without
// the CLI, a minimal edit of its [mcp_servers.qualithm] table.

const HEADER = /^\s*\[/
const OUR_TABLE =
  /^\s*\[\s*mcp_servers\s*\.\s*(?:qualithm|"qualithm"|'qualithm')\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$/

function tomlString(text: string): string | undefined {
  const basic = /^"((?:[^"\\]|\\.)*)"/.exec(text)
  if (basic !== null) {
    try {
      return JSON.parse(`"${basic[1] ?? ""}"`) as string
    } catch {
      return undefined
    }
  }
  return /^'([^']*)'/.exec(text)?.[1]
}

/** A one-line TOML array of strings, or undefined for any other value. */
function tomlArray(text: string): string[] | undefined {
  const list = /^\[(.*)\]\s*(?:#.*)?$/.exec(text)
  return list === null
    ? undefined
    : [...(list[1] ?? "").matchAll(/"(?:[^"\\]|\\.)*"|'[^']*'/g)].map((m) => tomlString(m[0]) ?? "")
}

/**
 * Reads the `[mcp_servers.qualithm]` table from Codex's config.toml. An entry it can't read
 * comes back with an empty command, so a connect rewrites it.
 */
function tomlEntry(text: string): ServerEntry | null {
  let found = false
  let inTable = false
  let command: string | undefined
  let args: string[] | undefined
  const env: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (HEADER.test(line)) {
      inTable = OUR_TABLE.test(line)
      found ||= inTable
      if (inTable && /\.\s*env\s*\]/.test(line)) {
        env.push("env")
      }
      continue
    }
    if (!inTable) {
      continue
    }
    const [, key, value = ""] = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line) ?? []
    if (key === "command") {
      command = tomlString(value)
    } else if (key === "args") {
      args = tomlArray(value)
    } else if (key === "env") {
      env.push("env")
    }
  }
  if (!found) {
    return null
  }
  return { command: command ?? "", args: args ?? [], ...(env.length === 0 ? {} : { env }) }
}

/** Codex's config.toml with the qualithm table replaced, or dropped when `target` is null. */
function withTomlEntry(text: string, target: ServerEntry | null): string {
  const kept: string[] = []
  let inTable = false
  for (const line of text.split(/\r?\n/)) {
    if (HEADER.test(line)) {
      inTable = OUR_TABLE.test(line)
    }
    if (!inTable) {
      kept.push(line)
    }
  }
  let out = kept.join("\n").replace(/\n+$/, "")
  if (target !== null) {
    const args = target.args.map((arg) => JSON.stringify(arg)).join(", ")
    const table = `[mcp_servers.${SERVER_NAME}]\ncommand = ${JSON.stringify(target.command)}\nargs = [${args}]`
    out = out === "" ? table : `${out}\n\n${table}`
  }
  return out === "" ? "" : `${out}\n`
}

/** One agent's report for an agent that shares the config file another's step already settled. */
function covered(agent: AgentId, by: AgentReport): AgentReport {
  const { status, config, before, after, error } = by
  return {
    agent,
    name: NAMES[agent],
    status,
    config,
    before,
    after,
    via: by.agent,
    ...(error === undefined ? {} : { error })
  }
}

/**
 * Whether ChatGPT desktop is installed. OpenAI's earlier ChatGPT app has the same bundle name but
 * another identifier, and doesn't read config.toml.
 */
function chatgptInstalled(host: AgentHost): boolean {
  return (
    host.platform === "darwin" &&
    host.applications.some((dir) => {
      const plist = join(dir, "ChatGPT.app", "Contents", "Info.plist")
      return isFile(plist) && readFileSync(plist, "utf8").includes("com.openai.codex")
    })
  )
}

function chatgptDesktop(
  host: AgentHost,
  cli: AgentReport,
  target: ServerEntry | null,
  server: AgentsResult["server"],
  dryRun: boolean
): AgentReport {
  const base = { agent: "chatgpt-desktop" as const, name: NAMES["chatgpt-desktop"] }
  // Disconnect also removes the entry an earlier release wrote for the Codex app.
  if (!chatgptInstalled(host) && (target !== null || !appInstalled(host, "Codex.app"))) {
    return { ...base, status: "not_installed" }
  }
  if (cli.status !== "not_installed") {
    return covered("chatgpt-desktop", cli)
  }
  const config = join(codexHome(host), "config.toml")
  const text = existsSync(config) ? readFileSync(config, "utf8") : ""
  const before = tomlEntry(text)
  if (target !== null && sameEntry(before, server)) {
    return { ...base, status: "already_connected", config, before, after: before }
  }
  if (target === null && before === null) {
    return { ...base, status: "not_connected", config, before: null, after: null }
  }
  if (!dryRun) {
    writeAtomic(config, withTomlEntry(text, target))
  }
  return { ...base, status: settled(target, before, dryRun), config, before, after: target }
}

/** Runs one agent's step, so a file it can't read or write fails that agent alone. */
async function guard(
  agent: AgentId,
  step: () => AgentReport | Promise<AgentReport>
): Promise<AgentReport> {
  try {
    return await step()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      agent,
      name: NAMES[agent],
      status: "failed",
      error: `${NAMES[agent].toLowerCase()}: ${reason}`
    }
  }
}

/** Removes an entry an earlier release left with the Gemini CLI; reports nothing without one. */
async function leftGeminiEntry(
  host: AgentHost,
  server: AgentsResult["server"],
  dryRun: boolean
): Promise<AgentReport[]> {
  const report = await guard("gemini-cli", () => jsonAgent(host, GEMINI_CLI, null, server, dryRun))
  return report.status === "not_installed" || report.status === "not_connected" ? [] : [report]
}

async function apply(host: AgentHost, connect: boolean, dryRun: boolean): Promise<AgentsResult> {
  const server = { name: SERVER_NAME, ...host.server }
  const target = connect ? { command: server.command, args: [...server.args] } : null
  const desktop = await guard("claude-desktop", () =>
    jsonAgent(host, CLAUDE_DESKTOP, target, server, dryRun)
  )
  const code = await guard("claude-code", async () =>
    cliAgent(host, CLAUDE_CODE, target, server, dryRun)
  )
  const codex = await guard("codex-cli", async () =>
    cliAgent(host, CODEX_CLI, target, server, dryRun)
  )
  const chatgpt = await guard("chatgpt-desktop", () =>
    chatgptDesktop(host, codex, target, server, dryRun)
  )
  const vscode = await guard("vscode", () => jsonAgent(host, VSCODE, target, server, dryRun))
  const cursor = await guard("cursor", () => jsonAgent(host, CURSOR, target, server, dryRun))
  const antigravity = await guard("antigravity", () =>
    jsonAgent(host, ANTIGRAVITY, target, server, dryRun)
  )
  const antigravityCli = await guard("antigravity-cli", () =>
    antigravity.status !== "not_installed" && jsonInstalled(host, ANTIGRAVITY_CLI)
      ? covered("antigravity-cli", antigravity)
      : jsonAgent(host, ANTIGRAVITY_CLI, target, server, dryRun)
  )
  const gemini = connect ? [] : await leftGeminiEntry(host, server, dryRun)
  const kiro = await guard("kiro", () => jsonAgent(host, KIRO, target, server, dryRun))
  const kimi = await guard("kimi-code", () => jsonAgent(host, KIMI_CODE, target, server, dryRun))
  const copilot = await guard("copilot-cli", () =>
    jsonAgent(host, COPILOT_CLI, target, server, dryRun)
  )
  const zed = await guard("zed", () => zedAgent(host, target, server, dryRun))
  return {
    server,
    agents: [
      desktop,
      code,
      chatgpt,
      codex,
      vscode,
      cursor,
      antigravity,
      antigravityCli,
      ...gemini,
      kiro,
      kimi,
      copilot,
      zed
    ]
  }
}

/**
 * Registers the qualithm MCP server with every supported agent installed on the host. Running it
 * again changes nothing; an entry that starts a different qualithm is updated.
 *
 * @param host - the machine
 * @param options - `dryRun` reports the changes without making them
 * @returns one report per agent; a failed agent never stops the others
 */
export async function connectAgents(
  host: AgentHost,
  options: { dryRun: boolean }
): Promise<AgentsResult> {
  return apply(host, true, options.dryRun)
}

/**
 * Removes the qualithm MCP server from every supported agent installed on the host.
 *
 * @param host - the machine
 * @param options - `dryRun` reports the changes without making them
 * @returns one report per agent; a failed agent never stops the others
 */
export async function disconnectAgents(
  host: AgentHost,
  options: { dryRun: boolean }
): Promise<AgentsResult> {
  return apply(host, false, options.dryRun)
}

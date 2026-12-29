import { parseArgs, type ParseArgsOptionsConfig } from "node:util"

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { DEFAULT_BASE_URL } from "@qualithm/platform"

import { cliText } from "./_hub/cli-text.ts"
import type { AgentHost } from "./agents/connect.ts"
import { fileLock, LoginSource, NOT_LOGGED_IN, type RefreshLock } from "./auth/login.ts"
import { type CredentialStore, keychainStore } from "./auth/store.ts"
import { accountCommands } from "./commands/account.ts"
import { runAgents } from "./commands/agents.ts"
import { applyCommands } from "./commands/apply.ts"
import { type AuthIo, runAuth } from "./commands/auth.ts"
import { authorityCommands } from "./commands/authorities.ts"
import { automationCommands } from "./commands/automations.ts"
import { billingCommands } from "./commands/billing.ts"
import { type BoardIo, runBoard } from "./commands/boards.ts"
import { capabilityCommands } from "./commands/capabilities.ts"
import { type Command, stringOption, type ToolCommand } from "./commands/command.ts"
import { askingTerminal, confirmDelete, type PersonTerminal } from "./commands/confirm.ts"
import { runConnect } from "./commands/connect.ts"
import { credentialCommands } from "./commands/credentials.ts"
import { dashboardCommands } from "./commands/dashboards.ts"
import { deviceCommands } from "./commands/devices.ts"
import { enrollmentCommands } from "./commands/enrollments.ts"
import { exportCommands } from "./commands/export.ts"
import { invoiceCommands } from "./commands/invoices.ts"
import { inviteCommands, memberCommands } from "./commands/members.ts"
import { scopeCommands } from "./commands/scopes.ts"
import { supportCommands } from "./commands/support.ts"
import { roleCommands, teamCommands, zoneCommands } from "./commands/teams.ts"
import { tokenCommands } from "./commands/tokens.ts"
import { runUpgrade } from "./commands/upgrade.ts"
import { activityCommands, eventCommands, usageCommands } from "./commands/usage.ts"
import { type CoreIo, runCore } from "./core/command.ts"
import { CliError, EXIT_CODES, exitCode, failure, type Result } from "./envelope.ts"
import { buildMcpServer, callTool, type SessionFactory } from "./mcp.ts"
import { appOrigin, carryFlags } from "./next.ts"
import {
  type FetchAPI,
  fileFailureStore,
  RecentFailures,
  Session,
  type SessionConfig
} from "./platform.ts"
import { missingZones, nextPage } from "./table.ts"
import { fillText, textsOf } from "./text.ts"
import { TOOLS } from "./tools/index.ts"
import { VERSION } from "./version.ts"

const texts = textsOf("messages-commands")

/** Where the CLI reads its settings and writes its output; tests pass their own. */
export type CliIo = {
  stdout: (text: string) => void
  stderr: (text: string) => void
  /** Environment variables; defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>
  /** The `fetch` platform calls go through; defaults to the global one. */
  fetch?: FetchAPI
  /** The terminal a person may be at, to ask before a delete; without it, none asks. @internal */
  terminal?: PersonTerminal
  /** Serves `qualithm mcp`; defaults to stdio. */
  serveMcp?: (server: ReturnType<typeof buildMcpServer>) => Promise<void>
  /** What `qualithm board` talks to; defaults to the user's core and terminal. @internal */
  board?: Omit<BoardIo, "stdout" | "stderr">
  /** The machine `qualithm agents` connects; defaults to this one. @internal */
  agents?: AgentHost
  /** What `qualithm core run` reaches for; defaults to the real machine. @internal */
  core?: Omit<CoreIo, "stdout" | "stderr">
  /** Where recent failed requests are kept for support tickets; defaults to a file. @internal */
  failures?: RecentFailures
  /** Where sign-ins are kept; defaults to the OS keychain. @internal */
  credentials?: CredentialStore
  /** What `qualithm login` and refreshes reach for; defaults to the real machine. @internal */
  login?: Pick<AuthIo, "openBrowser" | "timeoutMs" | "now"> & { lock?: RefreshLock }
}

/** Every command, in the order help lists them. */
export const COMMANDS: readonly Command[] = [
  ...accountCommands,
  ...activityCommands,
  ...authorityCommands,
  ...automationCommands,
  ...billingCommands,
  ...capabilityCommands,
  ...credentialCommands,
  ...dashboardCommands,
  ...deviceCommands,
  ...enrollmentCommands,
  ...eventCommands,
  ...inviteCommands,
  ...invoiceCommands,
  ...memberCommands,
  ...roleCommands,
  ...scopeCommands,
  ...supportCommands,
  ...teamCommands,
  ...tokenCommands,
  ...usageCommands,
  ...zoneCommands,
  ...applyCommands,
  ...exportCommands
]

const RESOURCE_ALIASES: Readonly<Record<string, string>> = {
  authorities: "authority",
  automations: "automation",
  capabilities: "capability",
  credentials: "credential",
  dashboards: "dashboard",
  devices: "device",
  enrollments: "enrollment",
  events: "event",
  invites: "invite",
  invoices: "invoice",
  members: "member",
  roles: "role",
  scopes: "scope",
  teams: "team",
  tokens: "token",
  "api-token": "token",
  zones: "zone"
}

const COMMON_OPTIONS = {
  url: { type: "string" },
  token: { type: "string" },
  team: { type: "string" },
  json: { type: "boolean" },
  "dry-run": { type: "boolean" },
  yes: { type: "boolean" },
  help: { type: "boolean", short: "h" }
} as const satisfies ParseArgsOptionsConfig

/** What `qualithm` on its own prints: the common tasks, on one screen. */
export const START = fillText(cliText.help.texts.start, {})

/** Every command, as `qualithm help all` prints it. */
export const USAGE = fillText(cliText.help.texts.qualithm, {})

/** What an export leaves out. */
const EXPORT_NOTES = fillText(cliText.help.texts.export, {})

// The full help's paragraphs, after its title and how to call it. A test holds the order.
const [, , FLAGS = "", VERBS = "", EXAMPLES = ""] = USAGE.trimEnd().split("\n\n")

/**
 * The full help's lines about one resource: its verbs, and the examples that use it.
 *
 * @param resource - the resource's own name, such as `device`
 * @returns the lines, with the flags every verb takes
 */
function resourceHelp(resource: string): string {
  const command = "qualithm "
  const verbs: string[] = []
  let inside = false
  for (const line of VERBS.split("\n").slice(1)) {
    const name = /^ {2}(\S+)/.exec(line)?.[1]
    inside = name === undefined ? inside : name === resource
    if (inside) {
      // A continuation line moves along with the verbs above it.
      verbs.push(`  ${name === undefined ? " ".repeat(command.length) : command}${line.slice(2)}`)
    }
  }
  const [heading = "", ...every] = EXAMPLES.split("\n")
  const examples = every.filter((line) => line.startsWith(`  ${command}${resource} `))
  return `${[
    verbs.join("\n"),
    FLAGS,
    ...(examples.length === 0 ? [] : [[heading, ...examples].join("\n")]),
    ...(resource === "export" ? [EXPORT_NOTES.trimEnd()] : [])
  ].join("\n\n")}\n`
}

function findCommand(resource: string, verb: string): Command | undefined {
  const name = RESOURCE_ALIASES[resource] ?? resource
  return COMMANDS.find(
    (command) =>
      command.path[0] === name &&
      command.path.length === 2 &&
      (command.path[1] === verb || (command.aliases?.includes(verb) ?? false))
  )
}

type Values = Readonly<Record<string, string | boolean | undefined>>

function pick(io: CliIo, values: Values, flag: string, name: string): string | undefined {
  const env = io.env ?? process.env
  const value = values[flag]
  return typeof value === "string" ? value : env[name] === "" ? undefined : env[name]
}

/** The API origin a sign-in is kept for. */
function apiOrigin(io: CliIo, values: Values): string {
  const baseUrl = pick(io, values, "url", "QUALITHM_API_URL") ?? DEFAULT_BASE_URL
  try {
    return new URL(baseUrl).origin
  } catch {
    throw new CliError(fillText(texts["url-invalid"], { url: baseUrl }))
  }
}

const stores = new WeakMap<CliIo, CredentialStore>()
const failureLogs = new WeakMap<CliIo, RecentFailures>()

function failureLog(io: CliIo): RecentFailures {
  let failures = io.failures ?? failureLogs.get(io)
  if (failures === undefined) {
    failures = new RecentFailures({ store: fileFailureStore() })
    failureLogs.set(io, failures)
  }
  return failures
}

function credentialStore(io: CliIo): CredentialStore {
  let store = io.credentials ?? stores.get(io)
  if (store === undefined) {
    store = keychainStore()
    stores.set(io, store)
  }
  return store
}

function loginSource(io: CliIo, values: Values): LoginSource {
  return new LoginSource({
    api: apiOrigin(io, values),
    store: credentialStore(io),
    fetch: io.fetch ?? (async (input, init) => fetch(input, init)),
    lock: io.login?.lock ?? fileLock(),
    ...(io.login?.now === undefined ? {} : { now: io.login.now })
  })
}

function sessionConfig(
  io: CliIo,
  values: Values,
  userAgent: string,
  signInOnly = false
): SessionConfig {
  // A token, from the flag or the environment, takes precedence over the stored sign-in.
  const token = signInOnly ? undefined : pick(io, values, "token", "QUALITHM_API_TOKEN")
  const baseUrl = pick(io, values, "url", "QUALITHM_API_URL")
  const team = pick(io, values, "team", "QUALITHM_TEAM")
  return {
    userAgent,
    failures: failureLog(io),
    ...(token === undefined ? { credential: loginSource(io, values) } : { token }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(team === undefined ? {} : { team }),
    ...(io.fetch === undefined ? {} : { fetch: io.fetch })
  }
}

function authIo(io: CliIo): AuthIo {
  return {
    stdout: io.stdout,
    stderr: io.stderr,
    fetch: io.fetch ?? (async (input, init) => fetch(input, init)),
    store: credentialStore(io),
    api: (values) => apiOrigin(io, values),
    override: (values) =>
      typeof values.token === "string"
        ? "--token"
        : pick(io, values, "token", "QUALITHM_API_TOKEN") === undefined
          ? undefined
          : "QUALITHM_API_TOKEN",
    newSession: (values, signInOnly) =>
      new Session(sessionConfig(io, values, `qualithm/${VERSION}`, signInOnly)),
    ...io.login
  }
}

function report(io: CliIo, json: boolean, result: Result, human: () => string): number {
  if (json) {
    io.stdout(`${JSON.stringify(result)}\n`)
  } else if (!result.ok) {
    io.stderr(`qualithm: ${result.message ?? texts["request-failed"]}\n`)
  } else if (result.dryRun === true && result.action !== undefined) {
    const { method, path, body } = result.action
    io.stdout(`${fillText(texts["dry-run-request"], { method, path })}\n`)
    if (body !== undefined) {
      io.stdout(`  body: ${JSON.stringify(body)}\n`)
    }
  } else {
    io.stdout(human())
  }
  return exitCode(result)
}

async function runToolCommand(command: ToolCommand, args: string[], io: CliIo): Promise<number> {
  let values: Record<string, string | boolean | undefined>
  let positionals: string[]
  try {
    ;({ values, positionals } = parseArgs({
      args,
      options: { ...COMMON_OPTIONS, ...command.options },
      allowPositionals: true,
      strict: true
    }))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return report(io, false, failure(new CliError(message.toLowerCase())), () => "")
  }
  const json = values.json === true
  if (values.help === true) {
    io.stdout(resourceHelp(command.path[0]))
    return EXIT_CODES.ok
  }
  let input: Record<string, unknown>
  try {
    input = command.toInput({ values, positionals })
  } catch (error) {
    return report(io, json, failure(error), () => "")
  }
  if (command.tool.mutating) {
    input.dryRun = values["dry-run"] === true
  }
  const config = sessionConfig(io, values, `qualithm/${VERSION}`)
  const newSession: SessionFactory = (dryRun) => new Session({ ...config, dryRun })
  if (command.inTeam === true) {
    try {
      input.teamId = await newSession(false).teamId()
    } catch (error) {
      return report(io, json, failure(error), () => "")
    }
  }
  const terminal = askingTerminal({
    env: io.env ?? process.env,
    values,
    ...(io.terminal === undefined ? {} : { terminal: io.terminal })
  })
  if (command.deletes !== undefined && terminal !== undefined) {
    try {
      const { dryRun: _dryRun, ...which } = input
      const found = await callTool(command.deletes.look, newSession, which)
      if (!found.ok) {
        return report(io, json, found, () => "")
      }
      await confirmDelete(terminal, io.stderr, command.deletes, found.data)
    } catch (error) {
      return report(io, json, failure(error), () => "")
    }
  }
  const result = await callTool(command.tool, newSession, input)
  return report(io, json, result, () => {
    const app = appOrigin(config.baseUrl ?? DEFAULT_BASE_URL)
    // Only what was typed: the environment still holds the rest when the next command runs.
    const text = carryFlags(command.human(result.data, input, app), {
      team: stringOption(values, "team"),
      url: stringOption(values, "url")
    })
    return "cursor" in command.options
      ? text + missingZones(result.data) + nextPage(result.data)
      : text
  })
}

async function runMcp(args: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({ args, options: COMMON_OPTIONS, strict: false })
  const config = sessionConfig(io, values, `qualithm-mcp/${VERSION}`)
  const newSession: SessionFactory = (dryRun) => new Session({ ...config, dryRun })
  let tools = TOOLS
  let signedIn: boolean
  try {
    signedIn =
      config.token !== undefined ||
      ((await (config.credential as LoginSource | undefined)?.present()) ?? false)
  } catch (error) {
    signedIn = false
    io.stderr(`qualithm: ${error instanceof Error ? error.message : String(error)}\n`)
  }
  if (!signedIn) {
    // Boards need no account: serve their tools alone, so flashing works before signing up.
    tools = TOOLS.filter((tool) => tool.local === true)
    io.stderr(`qualithm: ${fillText(texts["mcp-boards-only"], { reason: NOT_LOGGED_IN })}\n`)
  }
  const serve = io.serveMcp ?? (async (server) => server.connect(new StdioServerTransport()))
  await serve(buildMcpServer(newSession, VERSION, tools))
  return EXIT_CODES.ok
}

function boardIo(io: CliIo): BoardIo {
  return {
    newSession: (flags) => {
      const config = sessionConfig(io, flags, `qualithm/${VERSION}`)
      return (dryRun) => new Session({ ...config, dryRun })
    },
    ...io.board,
    stdout: io.stdout,
    stderr: io.stderr
  }
}

/** Commands that parse their own arguments. */
const SUBPROGRAMS: Readonly<
  Record<string, ((args: string[], io: CliIo) => Promise<number>) | undefined>
> = {
  mcp: runMcp,
  login: async (args, io) => runAuth("login", args, authIo(io)),
  logout: async (args, io) => runAuth("logout", args, authIo(io)),
  whoami: async (args, io) => runAuth("whoami", args, authIo(io)),
  board: async (args, io) => runBoard(args, boardIo(io)),
  deploy: async (args, io) => runBoard(["deploy", ...args], boardIo(io)),
  connect: async (args, io) =>
    runConnect(args, {
      auth: authIo(io),
      board: boardIo(io),
      signedIn: async (values) =>
        pick(io, values, "token", "QUALITHM_API_TOKEN") !== undefined ||
        loginSource(io, values).present(),
      app: (values) => appOrigin(apiOrigin(io, values))
    }),
  agents: async (args, io) =>
    runAgents(args, {
      stdout: io.stdout,
      stderr: io.stderr,
      ...(io.agents === undefined ? {} : { host: io.agents })
    }),
  core: async (args, io) => runCore(args, { ...io.core, stdout: io.stdout, stderr: io.stderr }),
  upgrade: async (args, io) =>
    runUpgrade(args, {
      stdout: io.stdout,
      stderr: io.stderr,
      ...(io.env === undefined ? {} : { env: io.env })
    })
}

function unknownCommand(command: string, help: string, io: CliIo): number {
  io.stderr(`qualithm: ${fillText(texts["unknown-command"], { command })}\n\n${help}`)
  return EXIT_CODES.usage
}

/** `qualithm help [command]`: the common tasks, `all` the commands, or one command's own help. */
async function runHelp(topic: string | undefined, io: CliIo): Promise<number> {
  if (topic === undefined || topic === "help") {
    io.stdout(START)
    return EXIT_CODES.ok
  }
  if (topic === "all" || topic === "mcp") {
    io.stdout(USAGE)
    return EXIT_CODES.ok
  }
  const subprogram = SUBPROGRAMS[topic]
  if (subprogram !== undefined) {
    return subprogram(["--help"], io)
  }
  const resource = RESOURCE_ALIASES[topic] ?? topic
  if (!COMMANDS.some((c) => c.path[0] === resource)) {
    return unknownCommand(topic, START, io)
  }
  io.stdout(resourceHelp(resource))
  return EXIT_CODES.ok
}

/**
 * Runs one CLI invocation. Never throws: every failure becomes an exit code and a message.
 *
 * @param argv - the arguments after the binary name
 * @param io - where output goes and settings come from
 * @returns the exit code
 */
export async function run(argv: readonly string[], io: CliIo): Promise<number> {
  const [first, second, ...rest] = argv
  switch (first) {
    case undefined:
      io.stderr(START)
      return EXIT_CODES.usage
    case "-h":
    case "--help":
      return runHelp(undefined, io)
    case "help":
      return runHelp(second, io)
    case "version":
    case "--version":
    case "-v":
      io.stdout(`qualithm ${VERSION}\n`)
      return EXIT_CODES.ok
    default:
      break
  }
  const subprogram = SUBPROGRAMS[first]
  if (subprogram !== undefined) {
    return subprogram(argv.slice(1), io)
  }
  // A single-word command, such as `apply`, takes its arguments where a verb would be.
  const single = COMMANDS.find((c): c is ToolCommand => c.path.length === 1 && c.path[0] === first)
  if (single !== undefined) {
    return runToolCommand(single, argv.slice(1), io)
  }
  const resource = RESOURCE_ALIASES[first] ?? first
  if (!COMMANDS.some((c) => c.path[0] === resource)) {
    return unknownCommand(second === undefined ? first : `${first} ${second}`, START, io)
  }
  if (second === undefined) {
    io.stderr(resourceHelp(resource))
    return EXIT_CODES.usage
  }
  if (second === "-h" || second === "--help" || second === "help") {
    return runHelp(first, io)
  }
  const command = findCommand(first, second)
  if (command === undefined) {
    return unknownCommand(`${first} ${second}`, resourceHelp(resource), io)
  }
  if ("refuse" in command) {
    io.stderr(`qualithm: ${command.refuse}\n`)
    return EXIT_CODES.usage
  }
  return runToolCommand(command, rest, io)
}

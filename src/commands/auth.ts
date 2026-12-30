import { spawn } from "node:child_process"
import { parseArgs } from "node:util"

import { AccountApi, TeamsApi } from "@qualithm/platform"

import { cliText } from "../_hub/cli-text.ts"
import {
  authorizeUrl,
  CLIENT_ID,
  discover,
  exchangeCode,
  listen,
  newState,
  pkce,
  resultPage,
  revoke,
  ROLES
} from "../auth/oauth.ts"
import type { CredentialStore } from "../auth/store.ts"
import { CliError, EXIT_CODES, exitCode, failure, type Result, success } from "../envelope.ts"
import { carryFlags, nextSteps, toRun } from "../next.ts"
import type { FetchAPI, Session } from "../platform.ts"
import { fillText, textsOf } from "../text.ts"
import { stringOption } from "./command.ts"

const texts = textsOf("messages-commands")

/** What `qualithm login`, `logout` and `whoami` reach for; tests pass their own. */
export type AuthIo = {
  stdout: (text: string) => void
  stderr: (text: string) => void
  fetch: FetchAPI
  store: CredentialStore
  /** The API origin, from `--url` or `QUALITHM_API_URL`, else production. */
  api: (values: Readonly<Record<string, string | boolean | undefined>>) => string
  /** The token that takes precedence over a sign-in, by where it came from, if one is set. */
  override: (values: Readonly<Record<string, string | boolean | undefined>>) => string | undefined
  /** A session on the credential the other commands would use, or on the sign-in alone. */
  newSession: (
    values: Readonly<Record<string, string | boolean | undefined>>,
    signInOnly?: boolean
  ) => Session
  /** Opens a URL in the system browser; resolves false when it can't. */
  openBrowser?: (url: string) => Promise<boolean>
  /** How long login waits for the browser. */
  timeoutMs?: number
  now?: () => number
}

export const AUTH_USAGE = fillText(cliText.help.texts.auth, {})

const OPTIONS = {
  url: { type: "string" },
  token: { type: "string" },
  team: { type: "string" },
  role: { type: "string" },
  "no-browser": { type: "boolean" },
  json: { type: "boolean" },
  "dry-run": { type: "boolean" },
  help: { type: "boolean", short: "h" }
} as const

/**
 * The command that opens a URL in the system browser, without a shell.
 *
 * @param url - the URL
 * @param platform - the OS
 * @returns the command and its arguments
 */
export function browserCommand(
  url: string,
  platform: NodeJS.Platform = process.platform
): [string, string[]] {
  return platform === "darwin"
    ? ["open", [url]]
    : platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : ["xdg-open", [url]]
}

/**
 * Opens a URL in the system browser.
 *
 * @param url - the URL
 * @param command - the command to run; the OS's own by default
 * @returns whether the command could be started
 */
export async function openBrowser(
  url: string,
  command: [string, string[]] = browserCommand(url)
): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command[0], command[1], {
      stdio: "ignore",
      detached: true,
      windowsHide: true
    })
    child.once("error", () => {
      resolve(false)
    })
    child.once("spawn", () => {
      child.unref()
      resolve(true)
    })
  })
}

const rank = (role: string): number => {
  const index = (ROLES as readonly string[]).indexOf(role)
  return index === -1 ? ROLES.length : index
}

/** The lower of two roles: a sign-in never acts above its ceiling or the member's role. */
const lower = (a: string, b: string): string => (rank(a) >= rank(b) ? a : b)

type Identity = {
  team: { id: string; name: string }
  role: string
  /** The signed-in member; an API token acts for a team, not a member, so it has none. */
  member?: { email: string }
}

async function identify(session: Session, ceiling?: string, member = false): Promise<Identity> {
  const { data } = await session.client.api(TeamsApi).listTeams({ limit: 2 })
  const [team, second] = data.items
  if (team === undefined || second !== undefined) {
    throw new CliError(texts["no-single-team"], "api")
  }
  const role =
    ceiling === undefined || ceiling === "" ? team.memberRole : lower(team.memberRole, ceiling)
  const identity: Identity = { team: { id: team.id, name: team.name }, role }
  if (member) {
    const { data: account } = await session.client.api(AccountApi).getAccount()
    identity.member = { email: account.email }
  }
  return identity
}

/**
 * Signs in through the browser and keeps the sign-in; it waits for the person to approve.
 *
 * @param values - the parsed flags
 * @param io - what it reaches for
 * @returns who signed in, for which team and role
 * @throws {CliError} when the sign-in is refused or times out
 */
export async function login(
  values: Readonly<Record<string, string | boolean | undefined>>,
  io: AuthIo
): Promise<Result> {
  const role = typeof values.role === "string" ? values.role : undefined
  if (role !== undefined && !(ROLES as readonly string[]).includes(role)) {
    throw new CliError(fillText(texts["role-invalid"], { roles: ROLES.join(", ") }))
  }
  const api = io.api(values)
  const server = await discover(api, io.fetch)
  if (values["dry-run"] === true) {
    return {
      ok: true,
      dryRun: true,
      action: { method: "POST", path: new URL(server.tokenEndpoint).pathname },
      data: { api, authorizationEndpoint: server.authorizationEndpoint, clientId: CLIENT_ID }
    }
  }
  const { verifier, challenge } = pkce()
  const state = newState()
  const page = resultPage(server)
  const loopback = await listen(
    { state, issuer: server.issuer, ...(page === undefined ? {} : { resultPage: page }) },
    io.timeoutMs
  )
  try {
    const url = authorizeUrl(server, {
      redirectUri: loopback.redirectUri,
      challenge,
      state,
      ...(role === undefined ? {} : { role })
    })
    const opened =
      values["no-browser"] !== true &&
      (await (io.openBrowser ?? (async (u: string) => openBrowser(u)))(url).catch(() => false))
    io.stderr(
      opened
        ? `${fillText(texts["browser-opened"], { url })}\n`
        : `${fillText(texts["open-sign-in-link"], { url })}\n`
    )
    const code = await loopback.code
    const signedIn = await exchangeCode(
      server,
      { code, redirectUri: loopback.redirectUri, verifier },
      io.fetch,
      io.now
    )
    const previous = await io.store.read(api).catch(() => undefined)
    await io.store.write(api, signedIn)
    if (previous !== undefined) {
      // The earlier sign-in is replaced; end its grant too, and never fail the login over it.
      await revoke(server, previous.refreshToken, io.fetch).catch(() => undefined)
    }
    const who = await identify(io.newSession(values, true), signedIn.scope, true)
    const override = io.override(values)
    if (override !== undefined) {
      io.stderr(`${fillText(texts["sign-in-overridden"], { variable: override })}\n`)
    }
    return success({ api, ...who, ...(override === undefined ? {} : { overriddenBy: override }) })
  } finally {
    loopback.close()
  }
}

async function logout(
  values: Readonly<Record<string, string | boolean | undefined>>,
  io: AuthIo
): Promise<Result> {
  const api = io.api(values)
  const stored = await io.store.read(api)
  if (stored === undefined) {
    return success({ api, loggedOut: false })
  }
  const server = await discover(api, io.fetch)
  if (values["dry-run"] === true) {
    return {
      ok: true,
      dryRun: true,
      action: { method: "POST", path: new URL(server.revocationEndpoint).pathname },
      data: { api }
    }
  }
  await revoke(server, stored.refreshToken, io.fetch)
  await io.store.clear(api)
  return success({ api, loggedOut: true })
}

async function whoami(
  values: Readonly<Record<string, string | boolean | undefined>>,
  io: AuthIo
): Promise<Result> {
  const api = io.api(values)
  const override = io.override(values)
  const stored = override === undefined ? await io.store.read(api) : undefined
  const who = await identify(io.newSession(values), stored?.scope, override === undefined)
  return success({ api, credential: override ?? "login", ...who })
}

function human(verb: string, data: Record<string, unknown>): string {
  const who = data as Partial<Identity> & { api: string; loggedOut?: boolean; credential?: string }
  if (verb === "logout") {
    return who.loggedOut === true
      ? `${fillText(texts["logged-out"], { api: who.api })}\n`
      : `${fillText(texts["was-not-logged-in"], { api: who.api })}\n`
  }
  const team = fillText(texts["team-and-role"], {
    name: who.team?.name ?? "",
    id: who.team?.id ?? "",
    role: who.role ?? ""
  })
  const line =
    who.member === undefined
      ? team
      : fillText(texts["member-in-team"], { email: who.member.email, team })
  return verb === "login"
    ? `${fillText(texts["logged-in"], { who: line })}\n${nextSteps([texts["see-your-devices"], toRun("device", "list")])}`
    : `${fillText(texts.whoami, { who: line, api: who.api, credential: who.credential === "login" ? texts["your-sign-in"] : (who.credential ?? "") })}\n`
}

/**
 * Runs `qualithm login`, `logout` or `whoami`. Never throws. No token ever reaches the output.
 *
 * @param verb - which one
 * @param args - its arguments
 * @param io - where output goes and what it reaches for
 * @returns the exit code
 */
export async function runAuth(
  verb: "login" | "logout" | "whoami",
  args: string[],
  io: AuthIo
): Promise<number> {
  let values: Record<string, string | boolean | undefined>
  try {
    ;({ values } = parseArgs({ args, options: OPTIONS, allowPositionals: false, strict: true }))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    io.stderr(`qualithm: ${message.toLowerCase()}\n`)
    return EXIT_CODES.usage
  }
  if (values.help === true) {
    io.stdout(AUTH_USAGE)
    return EXIT_CODES.ok
  }
  let result: Result
  try {
    result = await (verb === "login" ? login : verb === "logout" ? logout : whoami)(values, io)
  } catch (error) {
    result = failure(error)
  }
  if (values.json === true) {
    io.stdout(`${JSON.stringify(result)}\n`)
  } else if (!result.ok) {
    io.stderr(`qualithm: ${result.message ?? texts["request-failed"]}\n`)
  } else if (result.dryRun === true && result.action !== undefined) {
    io.stdout(
      `${fillText(texts["dry-run-request"], { method: result.action.method, path: result.action.path })}\n`
    )
  } else {
    const text = human(verb, result.data as Record<string, unknown>)
    io.stdout(carryFlags(text, { url: stringOption(values, "url") }))
  }
  return exitCode(result)
}

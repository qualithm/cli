import { AsyncLocalStorage } from "node:async_hooks"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

import { DEFAULT_BASE_URL, PlatformClient, TeamsApi } from "@qualithm/platform"

import { LOG_IN_AGAIN } from "./auth/oauth.ts"
import { CliError, DryRunError } from "./envelope.ts"
import { textsOf } from "./text.ts"

const texts = textsOf("messages-commands")

/** The `fetch` signature the platform client sends requests with. */
export type FetchAPI = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** Hands out the access token of a stored sign-in, refreshing it as needed. */
export type AccessTokenSource = {
  /**
   * @param rejected - the token the API just refused, so a fresh one is fetched past it
   * @returns the token to send
   */
  accessToken: (rejected?: string) => Promise<string>
}

/** How a command or tool reaches the platform. */
export type SessionConfig = {
  /** An API token; defaults to `QUALITHM_API_TOKEN`. Takes precedence over `credential`. */
  token?: string
  /** The stored sign-in, used when no token is given. */
  credential?: AccessTokenSource
  /** The API's base URL; defaults to `QUALITHM_API_URL`, else production. */
  baseUrl?: string
  /** The team to act on; defaults to the token's own team. */
  team?: string
  /** Plan mutations without sending them. */
  dryRun?: boolean
  /** Sent as the User-Agent, so API logs tell CLI and MCP traffic apart. */
  userAgent?: string
  /** The `fetch` to send requests with; defaults to the global one. */
  fetch?: FetchAPI
  /** Where failed requests are noted; defaults to the one this process shares. */
  failures?: RecentFailures
}

/** The most failed requests kept, as many as a ticket's diagnostics carry. */
const MAX_FAILURES = 20
/** The longest diagnostic text the API accepts. */
const MAX_DIAGNOSTIC_TEXT = 200
/** How long a failure stays recent enough to attach to a ticket. */
export const FAILURE_WINDOW_MS = 15 * 60 * 1000

/** One failed request: when, its error code and its request ID; never its body. */
export type FailureEntry = { at: number; code?: string; requestId?: string }

/** Where failures are kept between calls. */
export type FailureStore = {
  load: () => FailureEntry[]
  save: (entries: readonly FailureEntry[]) => void
}

/** Settings for {@link RecentFailures}. */
export type RecentFailuresConfig = {
  /** Where entries are kept; defaults to memory. */
  store?: FailureStore
  /** The clock, in milliseconds since the epoch. */
  now?: () => number
  /** How long a failure stays recent; defaults to {@link FAILURE_WINDOW_MS}. */
  windowMs?: number
}

/** What a ticket's diagnostics take from the recent failures. */
export type RecentSnapshot = {
  /** When it was taken; {@link RecentFailures.clear} forgets everything up to it. */
  at: number
  /** The distinct error codes, newest first. */
  errorCodes: string[]
  /** The failed requests' IDs, newest first. */
  requestIds: string[]
}

function diagnosticText(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" && value.length <= MAX_DIAGNOSTIC_TEXT
    ? value
    : undefined
}

function entryOf(value: unknown): FailureEntry | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined
  }
  const raw = value as { at?: unknown; code?: unknown; requestId?: unknown }
  if (typeof raw.at !== "number" || !Number.isFinite(raw.at)) {
    return undefined
  }
  const code = diagnosticText(raw.code)
  const requestId = diagnosticText(raw.requestId)
  return {
    at: raw.at,
    ...(code === undefined ? {} : { code }),
    ...(requestId === undefined ? {} : { requestId })
  }
}

/**
 * Failures kept in memory, for one process.
 *
 * @returns the store
 */
export function memoryFailureStore(): FailureStore {
  let kept: FailureEntry[] = []
  return {
    load: () => [...kept],
    save: (entries) => {
      kept = [...entries]
    }
  }
}

/**
 * Where the CLI keeps recent failures, so a later command's ticket can carry them.
 *
 * @param home - the user's home folder
 * @returns the file's path
 */
export function failuresPath(home: string = homedir()): string {
  return join(home, ".qualithm", "failures.json")
}

/**
 * Failures in a JSON file, reread on every call and replaced whole through a rename. A missing or
 * damaged file holds none.
 *
 * @param path - the file
 * @returns the store
 */
export function fileFailureStore(path: string = failuresPath()): FailureStore {
  return {
    load: () => {
      let parsed: unknown
      try {
        parsed = JSON.parse(readFileSync(path, "utf8"))
      } catch {
        return []
      }
      return Array.isArray(parsed) ? parsed.map(entryOf).filter((entry) => entry !== undefined) : []
    },
    save: (entries) => {
      // Diagnostics are best effort: a home folder that can't be written must not fail the command.
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        const temp = `${path}.${String(process.pid)}.tmp`
        writeFileSync(temp, `${JSON.stringify(entries)}\n`, { mode: 0o600 })
        renameSync(temp, path)
      } catch {
        return
      }
    }
  }
}

/**
 * The error codes and request IDs of recent failed requests, newest first, so a support ticket
 * carries them without the caller copying them out. Failures older than the window are dropped.
 */
export class RecentFailures {
  private readonly store: FailureStore
  private readonly now: () => number
  private readonly windowMs: number
  private readonly expected = new AsyncLocalStorage<ReadonlySet<number>>()

  /**
   * @param config - the store, clock and window
   */
  constructor(config: RecentFailuresConfig = {}) {
    this.store = config.store ?? memoryFailureStore()
    this.now = config.now ?? Date.now
    this.windowMs = config.windowMs ?? FAILURE_WINDOW_MS
  }

  private fresh(now: number): FailureEntry[] {
    return this.store.load().filter((entry) => entry.at > now - this.windowMs)
  }

  /**
   * Runs work whose own requests are expected to be refused, so a later ticket doesn't carry those
   * refusals. Failures of any other call are still noted.
   *
   * @param statuses - the HTTP statuses the work expects
   * @param work - the work
   * @returns what the work returns
   */
  async expecting<T>(statuses: readonly number[], work: () => Promise<T>): Promise<T> {
    return this.expected.run(new Set(statuses), work)
  }

  /**
   * Notes a failed response's error code and request ID.
   *
   * @param response - a non-2xx response; its body is read from a clone
   */
  async record(response: Response): Promise<void> {
    if (this.expected.getStore()?.has(response.status) === true) {
      return
    }
    let body: unknown
    try {
      body = await response.clone().json()
    } catch {
      body = undefined
    }
    const envelope = (typeof body === "object" && body !== null ? body : {}) as {
      code?: unknown
      requestId?: unknown
    }
    const code = diagnosticText(envelope.code)
    const requestId = diagnosticText(response.headers.get("Request-Id") ?? envelope.requestId)
    if (code === undefined && requestId === undefined) {
      return
    }
    const now = this.now()
    const entry: FailureEntry = {
      at: now,
      ...(code === undefined ? {} : { code }),
      ...(requestId === undefined ? {} : { requestId })
    }
    this.store.save([entry, ...this.fresh(now)].slice(0, MAX_FAILURES))
  }

  /**
   * The failures inside the window.
   *
   * @returns their codes and request IDs, and when they were read
   */
  recent(): RecentSnapshot {
    const at = this.now()
    const entries = this.fresh(at)
    const pick = (key: "code" | "requestId"): string[] => [
      ...new Set(entries.flatMap((entry) => (entry[key] === undefined ? [] : [entry[key]])))
    ]
    return { at, errorCodes: pick("code"), requestIds: pick("requestId") }
  }

  /**
   * Forgets every failure up to a time, once a ticket carries them.
   *
   * @param through - the snapshot's `at`
   */
  clear(through: number): void {
    this.store.save(this.fresh(this.now()).filter((entry) => entry.at > through))
  }
}

/** The failures sessions note when given none, so an MCP server keeps them across calls. */
export const recentFailures = new RecentFailures()

/**
 * Whether a path is a support call, whose own failures say nothing about the problem reported.
 *
 * @param pathname - the request's path
 * @returns true for a ticket or known-problem path
 */
export function isSupportPath(pathname: string): boolean {
  return pathname.includes("/support/") || pathname.includes("/known-problems")
}

// A loop, not /\/+$/, which backtracks quadratically on a long run of slashes.
function trimTrailingSlashes(url: string): string {
  let end = url.length
  while (end > 0 && url[end - 1] === "/") {
    end--
  }
  return url.slice(0, end)
}

/** Methods a dry run never sends. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

function bodyOf(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== "string" || init.body === "") {
    return undefined
  }
  try {
    return JSON.parse(init.body) as unknown
  } catch {
    return init.body
  }
}

/**
 * Wraps `fetch` to add the User-Agent, to note each failed response in `failures` and, on a dry
 * run, to refuse any mutating request by throwing the `DryRunError` that carries it.
 *
 * @param base - the `fetch` to wrap
 * @param config - the dry-run flag, User-Agent, stored sign-in and where failures are noted
 * @returns the wrapped `fetch`
 */
export function sessionFetch(
  base: FetchAPI,
  config: Pick<SessionConfig, "dryRun" | "userAgent" | "credential" | "failures">
): FetchAPI {
  const failures = config.failures ?? recentFailures
  const send = sendAuthorized(base, config)
  return async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase()
    const url = new URL(input instanceof Request ? input.url : input.toString())
    if (config.dryRun === true && !SAFE_METHODS.has(method)) {
      const body = bodyOf(init)
      throw new DryRunError({
        method,
        path: url.pathname + url.search,
        ...(body === undefined ? {} : { body })
      })
    }
    const response = await send(input, init)
    if (!response.ok && !isSupportPath(url.pathname)) {
      await failures.record(response)
    }
    return response
  }
}

/**
 * An `Authorization` value a request can carry. Checked first, since Node's `fetch` quotes a value
 * it refuses in its error, token and all.
 *
 * @throws {CliError} `refusal`, when the token has characters no token has
 */
function sendable(authorization: string, refusal = new CliError(texts["token-malformed"])): string {
  // Only what `Headers` drops around a value: any other space is part of it.
  const trimmed = authorization.replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, "")
  if (!/^[\x20-\x7e]*$/.test(trimmed)) {
    throw refusal
  }
  return trimmed
}

/** The client's token while a stored sign-in authorizes each request. */
const STAND_IN_TOKEN = "stored-sign-in"

/** The headers a call was given, with its authorization checked. */
function givenHeaders(given: RequestInit["headers"]): Headers {
  if (given === undefined || given instanceof Headers) {
    return new Headers(given)
  }
  const entries: [string, string][] = []
  for (const [name, value] of Symbol.iterator in given ? given : Object.entries(given)) {
    const text = String(value)
    entries.push([name, name.toLowerCase() === "authorization" ? sendable(text) : text])
  }
  return new Headers(entries)
}

/** The header for a stored sign-in's token. */
function signedInAs(token: string): string {
  return sendable(`Bearer ${token}`, new CliError(LOG_IN_AGAIN, "auth"))
}

function sendAuthorized(
  base: FetchAPI,
  config: Pick<SessionConfig, "userAgent" | "credential">
): FetchAPI {
  return async (input, init) => {
    const headers = givenHeaders(init?.headers)
    if (config.userAgent !== undefined) {
      headers.set("User-Agent", config.userAgent)
    }
    const { credential } = config
    const given = headers.get("Authorization")
    // A share link's token or a trigger's secret authorizes its own call; the session's token must
    // not replace it.
    if (credential === undefined || (given !== null && given !== `Bearer ${STAND_IN_TOKEN}`)) {
      return base(input, { ...init, headers })
    }
    const token = await credential.accessToken()
    headers.set("Authorization", signedInAs(token))
    const response = await base(input, { ...init, headers })
    if (response.status !== 401) {
      return response
    }
    // Revoked early or lapsed in flight: refresh once, then let a second refusal through.
    headers.set("Authorization", signedInAs(await credential.accessToken(token)))
    return base(input, { ...init, headers })
  }
}

/** One authenticated connection to the platform, shared by every call a command makes. */
export class Session {
  readonly client: PlatformClient
  /** The API this session talks to, without a trailing slash; the SDK's provisioning URL. */
  readonly baseUrl: string
  /** The User-Agent it sends, which says whether the CLI or the MCP server is calling. */
  readonly userAgent: string | undefined
  /** Where its failed requests are noted. */
  readonly failures: RecentFailures
  private team: string | undefined

  /**
   * @param config - token or stored sign-in, base URL, team, dry-run and User-Agent
   * @throws {PlatformError} when neither a token nor a stored sign-in is given, and none is set
   */
  constructor(config: SessionConfig = {}) {
    const base = config.fetch ?? (async (input, init) => fetch(input, init))
    const { credential, ...rest } = config
    this.userAgent = config.userAgent
    this.failures = config.failures ?? recentFailures
    const signedIn = config.token === undefined && credential !== undefined
    this.client = new PlatformClient({
      // A stored sign-in's token is set per request by `sessionFetch`; the client needs a stand-in.
      ...(signedIn ? { token: STAND_IN_TOKEN } : {}),
      ...(config.token === undefined ? {} : { token: config.token }),
      ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
      fetch: sessionFetch(base, { ...(signedIn ? config : rest), failures: this.failures })
    })
    this.team = config.team === "" ? undefined : config.team
    this.baseUrl = trimTrailingSlashes(
      config.baseUrl ?? process.env.QUALITHM_API_URL ?? DEFAULT_BASE_URL
    )
  }

  /**
   * The team every team-scoped call acts on: the configured one, else the token's only team,
   * asked of the API once.
   *
   * @returns the team ID
   * @throws {CliError} when the credential can act on no team, or on more than one
   */
  async teamId(): Promise<string> {
    if (this.team !== undefined) {
      return this.team
    }
    const { data } = await this.client.api(TeamsApi).listTeams({ limit: 2 })
    const [only, second] = data.items
    if (only === undefined || second !== undefined) {
      throw new CliError(texts["no-single-team"])
    }
    this.team = only.id
    return only.id
  }
}

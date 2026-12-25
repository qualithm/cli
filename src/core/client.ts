import { spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync } from "node:fs"
import { connect } from "node:net"
import { dirname } from "node:path"

import { cliText } from "../_hub/cli-text.ts"
import { canOpenSerial, NO_SERIAL } from "../board/native.ts"
import { CliError } from "../envelope.ts"
import { fillText } from "../text.ts"
import {
  type AuthHello,
  coreKeyPath,
  newNonce,
  proofHolds,
  readKey,
  UnprovenCoreError
} from "./auth.ts"
import {
  API_VERSION,
  type CoreRequest,
  type CoreResponse,
  type Hello,
  type Unversioned
} from "./protocol.ts"
import { coreLogPath, corePath } from "./socket.ts"

const { texts } = cliText["messages-core"]

/**
 * The running core is from another qualithm version, so it refuses every request until it's
 * stopped. Its code is `conflict`, a busy board's code too; the class tells the two apart.
 */
export class StaleCoreError extends CliError {
  constructor() {
    super(texts["core-stale"], "conflict")
  }
}

/**
 * The key file a client checks the core's proof against: the user's own on Windows, where another
 * user can create the core's pipe first; none elsewhere, where the socket's folder is the user's.
 *
 * @param platform - the OS
 * @returns the key file's path, or undefined
 */
export function clientKeyPath(platform: NodeJS.Platform = process.platform): string | undefined {
  return platform === "win32" ? coreKeyPath() : undefined
}

/**
 * Sends one request to the core and returns its reply's data. With a key file, the core must
 * first prove it holds the key, so nothing reaches a program squatting on the core's pipe.
 *
 * @param path - the socket path or Windows pipe name
 * @param request - the request, without `api`
 * @param keyPath - the key file the core proves it holds; none skips the proof
 * @param waitMs - how long to wait for the proof
 * @returns the reply's data
 * @throws {StaleCoreError} when the core is from another qualithm version
 * @throws {UnprovenCoreError} when the program on the pipe can't prove it's the user's core
 * @throws {CliError} when no core answers or the verb fails
 */
export async function sendCore(
  path: string,
  request: Unversioned<CoreRequest>,
  keyPath: string | undefined = clientKeyPath(),
  waitMs: number = PROOF_WAIT_MS
): Promise<unknown> {
  const line = `${JSON.stringify({ api: API_VERSION, ...request })}\n`
  const reply = await (keyPath === undefined
    ? exchange(path, [line])
    : provenExchange(path, line, keyPath, request.verb === "shutdown", waitMs))
  if (!reply.ok) {
    const { code, message } = reply.error
    // A core that predates a verb doesn't know it: it's from an older qualithm.
    const unknownVerb = code === "usage" && message.startsWith("bad request at verb:")
    throw code === "api_mismatch" || unknownVerb
      ? new StaleCoreError()
      : new CliError(message, code)
  }
  if (reply.api !== API_VERSION && request.verb !== "shutdown") {
    throw new StaleCoreError()
  }
  return reply.data
}

/** How long a client waits for the core's proof before it gives up on the program on the pipe. */
export const PROOF_WAIT_MS = 10000

/**
 * Sends `line` once the core proves it holds the key. A `shutdown` carries nothing private, so it
 * still reaches a core from before the proof, which would otherwise never stop.
 */
async function provenExchange(
  path: string,
  line: string,
  keyPath: string,
  shutdown: boolean,
  waitMs: number
): Promise<CoreResponse> {
  // With no key yet, a core from before the proof may be running: the challenge still tells it
  // apart from a squatter, though nothing can pass it.
  const key = readKey(keyPath)
  const nonce = newNonce()
  const hello: AuthHello = { auth: "hello", nonce }
  const unproven = new UnprovenCoreError(path)
  let replies: CoreResponse & { proven?: true }
  try {
    replies = await exchange(
      path,
      [`${JSON.stringify(hello)}\n`],
      (first) =>
        key !== undefined && isProof(first) && proofHolds(key, nonce, first.proof)
          ? line
          : undefined,
      { wait_ms: waitMs, error: unproven }
    )
  } catch (error) {
    if (shutdown && error === unproven) {
      return exchange(path, [line])
    }
    throw error
  }
  if ((replies as unknown) !== null && replies.proven === true) {
    return replies
  }
  if (shutdown) {
    return exchange(path, [line])
  }
  // A core from before the proof refuses the challenge as a bad request: say it's stale. Anything
  // else, a success above all, didn't come from the user's core.
  if (isStaleRefusal(replies)) {
    return replies
  }
  throw unproven
}

/** Whether `value` is how a core from before the proof refuses the challenge. */
function isStaleRefusal(value: unknown): value is CoreResponse {
  if (typeof value !== "object" || value === null) {
    return false
  }
  const { ok, error } = value as Record<string, unknown>
  if (ok !== false || typeof error !== "object" || error === null) {
    return false
  }
  const { code, message } = error as Record<string, unknown>
  return (
    code === "usage" && typeof message === "string" && message.startsWith("bad request at verb:")
  )
}

function isProof(value: unknown): value is { auth: "proof"; proof: string } {
  if (typeof value !== "object" || value === null) {
    return false
  }
  const { auth, proof } = value as Record<string, unknown>
  return auth === "proof" && typeof proof === "string"
}

/**
 * Writes `lines`, then reads reply lines. With `next`, the first reply decides: a line to send
 * marks the exchange proven and waits for the reply to it; undefined ends it with the first reply.
 * With `first`, no reply in time rejects with its error.
 */
async function exchange(
  path: string,
  lines: string[],
  next?: (first: unknown) => string | undefined,
  first?: { wait_ms: number; error: Error }
): Promise<CoreResponse & { proven?: true }> {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let buffer = ""
    let settled = false
    let proven = false
    const settle = (outcome: () => void): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        socket.destroy()
        outcome()
      }
    }
    // A program that never answers the challenge isn't the user's core.
    const timer =
      first === undefined
        ? undefined
        : setTimeout(() => {
            settle(() => {
              reject(first.error)
            })
          }, first.wait_ms)
    socket.setEncoding("utf8")
    socket.on("connect", () => {
      for (const line of lines) {
        socket.write(line)
      }
    })
    socket.on("data", (chunk: string) => {
      buffer += chunk
      for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
        const text = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let value: unknown
        try {
          value = JSON.parse(text)
        } catch {
          settle(() => {
            reject(new CliError(texts["core-reply-not-json"], "error"))
          })
          return
        }
        const follow = next !== undefined && !proven ? next(value) : undefined
        if (follow !== undefined) {
          proven = true
          clearTimeout(timer)
          socket.write(follow)
          continue
        }
        settle(() => {
          resolve(proven ? { ...(value as CoreResponse), proven: true } : (value as CoreResponse))
        })
        return
      }
    })
    socket.on("error", (error) => {
      settle(() => {
        reject(
          new CliError(
            fillText(texts["core-unreachable"], { path, reason: error.message }),
            "unavailable"
          )
        )
      })
    })
    socket.on("close", () => {
      settle(() => {
        reject(new CliError(texts["core-closed-early"], "unavailable"))
      })
    })
  })
}

/**
 * Whether a core answers on `path`.
 *
 * @param path - the socket path or Windows pipe name
 * @returns true when something accepts a connection there
 */
export async function coreAnswers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path)
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("error", () => {
      socket.destroy()
      resolve(false)
    })
  })
}

/** How a client waits for a core it started. */
export type EnsureConfig = {
  /** Starts a core on the path, without waiting for it. */
  start: (path: string) => void
  /** Whether the core `start` starts can open serial ports. Defaults to false. */
  serial?: boolean
  wait_ms: number
  poll_ms: number
  sleep: (ms: number) => Promise<void>
}

/** Waits until a core answers on `path`, or none does. */
async function settles(path: string, answers: boolean, config: EnsureConfig): Promise<void> {
  const deadline = Date.now() + config.wait_ms
  while ((await coreAnswers(path)) !== answers) {
    if (Date.now() >= deadline) {
      throw new CliError(
        fillText(texts[answers ? "core-start-timeout" : "core-stop-timeout"], { path }),
        "unavailable"
      )
    }
    await config.sleep(config.poll_ms)
  }
}

/**
 * Connects to the user's core, starting one when none answers. A core that can't open serial ports,
 * as one started under node can't, gives way to one that can, or every board command through it
 * would fail.
 *
 * @param path - the socket path or Windows pipe name
 * @param config - how to start and wait
 * @returns the core's `hello`
 * @throws {StaleCoreError} when the core is from another qualithm version
 * @throws {CliError} when the core doesn't come up in time
 */
export async function ensureCore(path: string, config: EnsureConfig): Promise<Hello> {
  if (await coreAnswers(path)) {
    const hello = (await sendCore(path, { verb: "hello" })) as Hello
    if (hello.serial !== false || config.serial !== true) {
      return hello
    }
    await stopCore(path, config)
  }
  return startCore(path, config)
}

/** Stops the core on `path` and waits until it has let the socket go. */
async function stopCore(path: string, config: EnsureConfig): Promise<void> {
  await sendCore(path, { verb: "shutdown" })
  await settles(path, false, config)
}

/** Starts a core on `path` and waits for its `hello`. */
async function startCore(path: string, config: EnsureConfig): Promise<Hello> {
  config.start(path)
  await settles(path, true, config)
  return (await sendCore(path, { verb: "hello" })) as Hello
}

/**
 * The command that runs this same `qualithm`: the binary alone when compiled, the runtime and
 * script otherwise.
 *
 * @param execPath - the running executable
 * @param script - the script it runs, if any
 * @returns the program and its leading arguments
 */
export function selfCommand(
  execPath: string = process.execPath,
  script: string | undefined = process.argv[1]
): string[] {
  // A compiled Bun binary reports its embedded entry point under a virtual root.
  const compiled = script === undefined || script.startsWith("/$bunfs/") || script.includes("~BUN")
  return compiled ? [execPath] : [execPath, script]
}

/**
 * Starts `qualithm core run` in the background, detached from this process, with its output
 * appended to `log`.
 *
 * @param path - the socket path the core listens on
 * @param log - the file the core writes to
 * @param command - the program and leading arguments that run `qualithm`
 */
export function startDetached(path: string, log: string, command: string[] = selfCommand()): void {
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 })
  const out = openSync(log, "a", 0o600)
  const [program = process.execPath, ...lead] = command
  try {
    const child = spawn(program, [...lead, "core", "run", "--socket", path], {
      detached: true,
      stdio: ["ignore", out, out],
      windowsHide: true
    })
    child.unref()
  } finally {
    closeSync(out)
  }
}

/** Sends requests to a device core; the faces' one seam onto it. */
export type CoreClient = {
  send: (request: Unversioned<CoreRequest>) => Promise<unknown>
}

/** The production start and wait: a detached core, given ten seconds to listen. */
export const defaultEnsureConfig: EnsureConfig = {
  start: (path) => {
    startDetached(path, coreLogPath())
  },
  serial: canOpenSerial(),
  wait_ms: 10000,
  poll_ms: 50,
  sleep: async (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Replaces a core that just failed to open a serial port. Only one older than `hello.serial` gets
 * this far, since {@link ensureCore} replaces one that says it can't; another client may have
 * replaced it already.
 */
async function replaceOlderCore(path: string, config: EnsureConfig): Promise<void> {
  if (await coreAnswers(path)) {
    const hello = (await sendCore(path, { verb: "hello" })) as Hello
    if (hello.serial === true) {
      return
    }
    await stopCore(path, config)
  }
  await startCore(path, config)
}

/**
 * A client of the user's core over its socket. The first request starts the core when none is
 * running and checks its version.
 *
 * @param socket - the socket path or Windows pipe name; the user's own, found on first use, by
 *   default
 * @param ensure - how to start and wait for a core
 * @returns the client
 */
export function socketClient(
  socket?: string,
  ensure: EnsureConfig = defaultEnsureConfig
): CoreClient {
  let ready: Promise<Hello> | undefined
  let replacing: Promise<void> | undefined
  return {
    send: async (request) => {
      // Found here, not at construction, so importing the package never reads the home folder.
      const path = socket ?? corePath()
      ready ??= ensureCore(path, ensure)
      try {
        await ready
      } catch (error) {
        ready = undefined
        throw error
      }
      try {
        return await sendCore(path, request)
      } catch (error) {
        if (ensure.serial !== true || !(error instanceof CliError) || error.message !== NO_SERIAL) {
          throw error
        }
        // The core failed before it touched the board, so the request can go to another one.
        replacing ??= replaceOlderCore(path, ensure).finally(() => {
          replacing = undefined
        })
        await replacing
        return sendCore(path, request)
      }
    }
  }
}

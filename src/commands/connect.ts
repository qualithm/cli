import { relative } from "node:path"
import { parseArgs } from "node:util"

import { PlatformError, ScopesApi, TeamsApi } from "@qualithm/platform"

import { cliText } from "../_hub/cli-text.ts"
import { findProject, MAIN } from "../board/starter.ts"
import { socketClient } from "../core/client.ts"
import { CliError, EXIT_CODES, exitCode, failure, type Result, success } from "../envelope.ts"
import { appLink, carryFlags, nextSteps, toRun } from "../next.ts"
import type { Session } from "../platform.ts"
import { fillText, textsOf } from "../text.ts"
import {
  connectFirstDevice,
  type FirstDevice,
  type FirstDeviceRequest,
  type FirstDeviceStep
} from "../tools/first-device.ts"
import { terminalWifi } from "../tools/provision.ts"
import { type AuthIo, login } from "./auth.ts"
import { type BoardIo, defaultAsk } from "./boards.ts"
import { intOption, stringOption } from "./command.ts"

const texts = textsOf("messages-commands")
const toolTexts = textsOf("messages-tools")

type Values = Readonly<Record<string, string | boolean | undefined>>

/** What `qualithm connect` reaches for; tests pass their own. */
export type ConnectIo = {
  auth: AuthIo
  board: BoardIo
  /** Whether there is a sign-in or a token to use, so the browser isn't needed. */
  signedIn: (values: Values) => Promise<boolean>
  /** The app's origin, for an API that has one. */
  app: (values: Values) => string | undefined
}

/** The folder the starter project goes in when none is named. */
const DEFAULT_FOLDER = "my-first-device"

/** The longest wait the wait tools take. */
const MAX_TIMEOUT_S = 3600

const CONNECT_USAGE = fillText(cliText.help.texts.connect, {})

const OPTIONS = {
  scope: { type: "string" },
  virtual: { type: "boolean" },
  serial: { type: "string" },
  wifi: { type: "string" },
  timeout: { type: "string" },
  "no-browser": { type: "boolean" },
  url: { type: "string" },
  token: { type: "string" },
  team: { type: "string" },
  json: { type: "boolean" },
  "dry-run": { type: "boolean" },
  help: { type: "boolean", short: "h" }
} as const

/** The scope must be the signed-in team's: setup's line names one, and may be pasted elsewhere. */
async function checkScope(session: Session, scopeId: string): Promise<void> {
  const teamId = await session.teamId()
  try {
    await session.client.api(ScopesApi).getScope({ teamId, scopeId })
  } catch (error) {
    if (error instanceof PlatformError && error.status === 404) {
      throw new CliError(fillText(texts["scope-in-other-team"], { scope: scopeId }), "not_found")
    }
    throw error
  }
}

/** Whether the stored sign-in no longer works. A token is the person's to replace, so it isn't checked. */
async function hasEnded(values: Values, auth: AuthIo): Promise<boolean> {
  if (auth.override(values) !== undefined) {
    return false
  }
  try {
    await auth.newSession(values).client.api(TeamsApi).listTeams({ limit: 1 })
    return false
  } catch (error) {
    // The client wraps what a refused sign-in throws, so this reads the envelope's code.
    if (exitCode(failure(error)) === EXIT_CODES.auth) {
      return true
    }
    throw error
  }
}

/** What the flags name, checked before anything is asked of the person. */
function targetOf(values: Values): Omit<FirstDeviceRequest, "dir"> & { virtual: boolean } {
  const scopeId = stringOption(values, "scope")
  const serialNumber = stringOption(values, "serial")
  const wifiNetwork = stringOption(values, "wifi")
  const timeoutSeconds = intOption(values, "timeout")
  const virtual = values.virtual === true
  if (virtual && (serialNumber !== undefined || wifiNetwork !== undefined)) {
    throw new CliError(toolTexts["virtual-device-options"], "usage")
  }
  if (timeoutSeconds !== undefined && (timeoutSeconds < 1 || timeoutSeconds > MAX_TIMEOUT_S)) {
    throw new CliError(texts["timeout-out-of-range"], "usage")
  }
  return {
    virtual,
    ...(scopeId !== undefined && { scopeId }),
    ...(serialNumber !== undefined && { serialNumber }),
    ...(wifiNetwork !== undefined && { wifiNetwork }),
    ...(timeoutSeconds !== undefined && { timeoutSeconds })
  }
}

async function connect(values: Values, folder: string, io: ConnectIo): Promise<Result> {
  const { stderr } = io.auth
  const target = targetOf(values)
  const { scopeId, virtual } = target
  const signedIn = await io.signedIn(values)
  // Before the browser opens, so a folder that can't be used doesn't cost a sign-in.
  const project = await findProject(folder)
  if (values["dry-run"] === true) {
    return { ok: true, dryRun: true, data: { project, signIn: !signedIn, virtual } }
  }
  if (!signedIn) {
    await login(values, io.auth)
  } else if (await hasEnded(values, io.auth)) {
    stderr(`${texts["signing-in-again"]}\n`)
    await login(values, io.auth)
  }
  const session = io.auth.newSession(values)
  if (scopeId !== undefined) {
    await checkScope(session, scopeId)
  }
  const ask = io.board.ask ?? defaultAsk(io.board)
  const lookup = io.board.wifiLookup ?? {}
  const said: Record<FirstDeviceStep, (dir: string, created: boolean) => string | undefined> = {
    project: (dir, created) =>
      fillText(texts[created ? "starter-written" : "project-found"], { path: dir }),
    deployed: () => texts[virtual ? "waiting-for-computer" : "waiting-for-board"],
    connected: () => texts["waiting-for-reading"],
    reading: () => undefined
  }
  return success(
    await connectFirstDevice(
      session,
      io.board.client ?? socketClient(),
      { dir: folder, ...target },
      {
        lookup,
        ...(ask !== undefined && { wifi: terminalWifi(ask, lookup) }),
        ...(io.board.sdk !== undefined && { sdk: io.board.sdk })
      },
      (step, { dir, created }) => {
        const line = said[step](dir, created)
        if (line !== undefined) {
          stderr(`${line}\n`)
        }
      }
    )
  )
}

/** The folder as a person would type it from here. */
function typed(dir: string): string {
  const near = relative(process.cwd(), dir)
  return near === "" ? "." : near.startsWith("..") ? dir : near
}

function human({ project, state }: FirstDevice, values: Values, app: string | undefined): string {
  const folder = typed(project.dir)
  const readings = Object.entries(state.metrics)
    .map(([metric, value]) => `${metric} ${String(value)}`)
    .join(", ")
  const deploy = toRun("deploy", folder, ...(values.virtual === true ? ["--virtual"] : []))
  return `${fillText(texts["first-device-online"], { id: state.deviceId, readings })}\n${nextSteps(
    [texts["open-it"], appLink(app, "scopes", state.scopeId, "devices", state.deviceId)],
    [texts["change-program"], folder === "." ? MAIN : `${folder}/${MAIN}`],
    [texts["send-change"], deploy]
  )}`
}

/**
 * Runs `qualithm connect`: signs in when needed, writes a starter project, puts it on a board or
 * this computer, and waits for the first reading. Never throws. The person signs in in their
 * browser; the CLI only waits for them.
 *
 * @param args - the arguments after `connect`
 * @param io - what it reaches for
 * @returns the exit code
 */
export async function runConnect(args: readonly string[], io: ConnectIo): Promise<number> {
  const { stdout, stderr } = io.auth
  let values: Values
  let positionals: string[]
  try {
    ;({ values, positionals } = parseArgs({
      args: [...args],
      options: OPTIONS,
      allowPositionals: true,
      strict: true
    }))
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).toLowerCase()
    if (args.includes("--json")) {
      stdout(`${JSON.stringify(failure(new CliError(message, "usage")))}\n`)
    } else {
      stderr(`qualithm: ${message}\n`)
    }
    return EXIT_CODES.usage
  }
  if (values.help === true) {
    stdout(CONNECT_USAGE)
    return EXIT_CODES.ok
  }
  let result: Result
  try {
    result = await connect(values, positionals[0] ?? DEFAULT_FOLDER, io)
  } catch (error) {
    result = failure(error)
  }
  if (values.json === true) {
    stdout(`${JSON.stringify(result)}\n`)
  } else if (!result.ok) {
    stderr(`qualithm: ${result.message ?? texts["request-failed"]}\n`)
  } else if (result.dryRun === true) {
    const { project, signIn } = result.data as {
      project: { dir: string; created: boolean }
      signIn: boolean
    }
    const plan = [
      ...(signIn ? [texts["would-sign-in"]] : []),
      fillText(texts[project.created ? "would-write-starter" : "project-found"], {
        path: project.dir
      }),
      texts[values.virtual === true ? "would-connect-computer" : "would-connect-board"]
    ]
    stdout(`${plan.join("\n")}\n`)
  } else {
    stdout(
      carryFlags(human(result.data as FirstDevice, values, io.app(values)), {
        team: stringOption(values, "team"),
        url: stringOption(values, "url")
      })
    )
  }
  return exitCode(result)
}

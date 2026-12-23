import { resolve } from "node:path"

import { DevicesApi, PlatformError } from "@qualithm/platform"
import { z } from "zod"

import { MICROPYTHON_PICO_2_W } from "../board/firmware.ts"
import { pickBoard } from "../board/flash.ts"
import { DEVICE_SDK, loadDeviceSdk, type LoadedSdk } from "../board/sdk.ts"
import { collectProject, type Setup } from "../board/sync.ts"
import { type DeployResult, type KeptFlash, pickRunning, type ProbeResult } from "../core/boards.ts"
import type { CoreClient } from "../core/client.ts"
import { MAX_LIMIT, MAX_WAIT_MS } from "../core/protocol.ts"
import type { ListedBoard } from "../core/records.ts"
import type { LogPage } from "../core/taps.ts"
import { virtualSerial } from "../core/virtual.ts"
import { CliError } from "../envelope.ts"
import type { Session } from "../platform.ts"
import {
  keychainWifi,
  makeSetup,
  pickNetwork,
  pickScope,
  type Provisioned,
  type WifiLookup,
  type WifiResolver
} from "./provision.ts"
import { boardDecisions } from "./receipt.ts"
import { defineTool, dryRunInput, type Tool } from "./tool.ts"

const serialNumber = {
  serialNumber: z
    .string()
    .min(1)
    .optional()
    .describe("the board's USB serial number, needed when more than one board is plugged in")
}

const namedBoard = {
  serialNumber: z.string().min(1).describe("the board's USB serial number")
}

/** How the board tools find what a new board needs. */
export type BoardToolOptions = {
  /** Finds the Wi-Fi details; the keychain alone by default, so an agent never sees them. */
  wifi?: WifiResolver
  /** What the default resolver and a dry run reach for. */
  lookup?: WifiLookup
  /** Loads the device SDK a deploy sends the core; the release this CLI pins by default. */
  sdk?: () => Promise<LoadedSdk>
}

/** Says why a deploy reached for the platform, keeping a CLI error's own code. */
function claimNeedsPlatform(error: unknown): unknown {
  if (error instanceof CliError) {
    return error
  }
  const reason = error instanceof Error ? error.message : String(error)
  return new CliError(
    `the board isn't claimed yet, and claiming it needs the platform: ${reason}`,
    "auth"
  )
}

/**
 * The device a board's credential is for, when it was deleted: its credential can never work again,
 * so the board has to be claimed as a new one.
 *
 * Only the platform's own answer counts. A board claimed by another team, or a deploy that is
 * signed out or offline, leaves the credential alone.
 *
 * @param session - the platform
 * @param state - what the board holds
 * @returns the deleted device's id, or `undefined`
 */
async function deletedDevice(session: Session, state: ProbeResult): Promise<string | undefined> {
  if (state.device === undefined) {
    return undefined
  }
  const { deviceId, teamId } = state.device
  try {
    if ((await session.teamId()) !== teamId) {
      return undefined
    }
    await session.client.api(DevicesApi).getDevice({ teamId, deviceId })
    return undefined
  } catch (error) {
    // The platform's own code, so a proxy's 404 never costs a board its claim.
    const gone =
      error instanceof PlatformError && error.status === 404 && error.code === "not_found"
    return gone ? deviceId : undefined
  }
}

/** What a console exchange returns. */
export type ConsoleReply = {
  board: LogPage["board"]
  /** What the board printed after the input, echo included. */
  output: string
  /** Pass to `board_logs` as `after` to read on from here. */
  next: number
}

async function list(client: CoreClient): Promise<ListedBoard[]> {
  return (await client.send({ verb: "list" })) as ListedBoard[]
}

/** A board as `list_boards` reports it. */
export type ReportedBoard = ListedBoard & {
  /** Whether the SDK release on record is the one a deploy installs now; absent with no record. */
  sdkCurrent?: boolean
}

/**
 * Marks a listed board with whether its SDK on record is the release this `qualithm` deploys.
 *
 * @param board - the board, as the core lists it
 * @returns the board, marked when it has a record
 */
export function reportBoard(board: ListedBoard): ReportedBoard {
  return board.sdk === undefined
    ? board
    : { ...board, sdkCurrent: board.sdk === DEVICE_SDK.version }
}

async function logs(
  client: CoreClient,
  serial: string | undefined,
  after: number,
  waitMs: number
): Promise<LogPage> {
  return (await client.send({
    verb: "logs",
    ...(serial === undefined ? {} : { serialNumber: serial }),
    after,
    wait_ms: waitMs,
    limit: MAX_LIMIT
  })) as LogPage
}

function endsWithControl(text: string): boolean {
  return text.length > 0 && text.charCodeAt(text.length - 1) < 0x20
}

/**
 * Types `input` into a board's console and collects what it prints for `waitMs`.
 *
 * @param client - the core
 * @param serial - which board
 * @param input - the text to type; a line ending is added unless it ends with a control
 *   character, such as a line ending or Ctrl-C
 * @param waitMs - how long to collect output
 * @returns the board's output after the input
 */
export async function consoleExchange(
  client: CoreClient,
  serial: string | undefined,
  input: string,
  waitMs: number
): Promise<ConsoleReply> {
  let next = await tail(client, serial)
  let page: LogPage | undefined
  await client.send({
    verb: "write",
    ...(serial === undefined ? {} : { serialNumber: serial }),
    data: endsWithControl(input) ? input : `${input}\r\n`
  })
  let output = ""
  const deadline = Date.now() + waitMs
  for (let left = waitMs; left > 0; left = deadline - Date.now()) {
    page = await logs(client, serial, next, left)
    output += page.chunks.map((c) => c.text).join("")
    ;({ next } = page)
  }
  page ??= await logs(client, serial, next, 0)
  return { board: page.board, output, next }
}

/**
 * The sequence number of a board's newest buffered output, so a reader can start from now.
 *
 * @param client - the core
 * @param serial - which board
 * @returns the number to pass as `after`
 */
export async function tail(client: CoreClient, serial: string | undefined): Promise<number> {
  let page = await logs(client, serial, 0, 0)
  while (page.more) {
    page = await logs(client, serial, page.next, 0)
  }
  return page.next
}

/**
 * The board tools over `client`: the same calls the `qualithm board` commands make.
 *
 * @param client - the device core
 * @param options - how a deploy finds Wi-Fi details; the keychain alone by default
 * @returns the tools
 */
export function boardTools(client: CoreClient, options: BoardToolOptions = {}): Tool[] {
  const resolveWifi = options.wifi ?? keychainWifi(options.lookup)
  const loadSdk = options.sdk ?? (async () => loadDeviceSdk())

  return [
    defineTool({
      name: "list_boards",
      description:
        "List the boards plugged into this computer: Pico 2 Ws running MicroPython or waiting in BOOTSEL to be flashed, and ESP32-S3, C3 and C6 boards. A board this computer deployed to carries `sdk`, the Qualithm Device SDK release that deploy left on it, and `sdkCurrent`, false when deploying its project again would install a different release.",
      mutating: false,
      operations: [],
      local: true,
      input: {},
      run: async () => (await list(client)).map(reportBoard)
    }),
    defineTool({
      name: "flash_board",
      description: `Put MicroPython ${MICROPYTHON_PICO_2_W.version} on a plugged-in Pico 2 W or ESP32-S3, C3 or C6, blank or running, and check it came back running that release. With \`image\`, write that whole-flash image to an ESP32 instead, such as a compiled Arduino sketch's merged binary. An ESP32 keeps its Wi-Fi details and device credential, so it comes back as the same device; its other files are erased, so deploy the project again. With \`image\` or \`erase\`, those go too.`,
      mutating: true,
      operations: [],
      local: true,
      input: {
        ...serialNumber,
        image: z
          .string()
          .min(1)
          .optional()
          .describe(
            "a whole-flash ESP32 image on this computer to write at address 0, in place of MicroPython"
          ),
        erase: z
          .boolean()
          .optional()
          .describe(
            "also erase an ESP32's Wi-Fi details and device credential, as before giving it away"
          ),
        ...dryRunInput
      },
      run: async (_session, input) => {
        const image = input.image === undefined ? undefined : resolve(input.image)
        if (input.dryRun === true) {
          const board = pickBoard(await list(client), input.serialNumber)
          return image === undefined
            ? { board, version: MICROPYTHON_PICO_2_W.version }
            : { board, image }
        }
        if (image !== undefined) {
          return client.send({
            verb: "flash_image",
            path: image,
            ...(input.serialNumber === undefined ? {} : { serialNumber: input.serialNumber })
          })
        }
        const flashed = (await client.send({
          verb: "flash",
          ...(input.serialNumber === undefined ? {} : { serialNumber: input.serialNumber }),
          ...(input.erase === true ? { erase: true } : {})
        })) as KeptFlash
        return { ...flashed, decisions: boardDecisions({ firmware: flashed.version }) }
      }
    }),
    defineTool({
      name: "reset_board",
      description:
        "Restart a running board, as its reset button would, and wait until it is running again.",
      mutating: true,
      operations: [],
      local: true,
      input: { ...serialNumber, ...dryRunInput },
      run: async (_session, input) => {
        if (input.dryRun === true) {
          const board = pickRunning(await list(client), input.serialNumber)
          return { board }
        }
        return client.send({
          verb: "reset",
          ...(input.serialNumber === undefined ? {} : { serialNumber: input.serialNumber })
        })
      }
    }),
    defineTool({
      name: "deploy_project",
      description:
        "Put a MicroPython project folder on a plugged-in Pico 2 W or ESP32-S3, C3 or C6 and restart it so main.py runs. Installs the Qualithm Device SDK beside it, writes only files that changed since the last deploy, flashes MicroPython first on a board that doesn't run it, and never touches the device's credential, unless that device was deleted: then the board is claimed again as a new device. On an ESP32 the result carries a `tls_memory_low` warning when the program's imports leave too little memory for a TLS connection. With `virtual`, runs the project on this computer as a virtual device instead: no board, the host's network, and a device on the platform like any other; read its output with board_logs and serialNumber `virtual:<folder name>`.",
      mutating: true,
      operations: ["createEnrollment", "getDevice", "listScopes"],
      local: true,
      input: {
        dir: z.string().min(1).describe("the project folder on this computer"),
        ...serialNumber,
        scopeId: z
          .string()
          .min(1)
          .optional()
          .describe("the scope a new board joins; needed only when the team has several"),
        wifiNetwork: z
          .string()
          .min(1)
          .optional()
          .describe(
            "the Wi-Fi network a new board joins; defaults to this computer's likeliest. The passphrase is read from this computer's keychain, never passed here"
          ),
        virtual: z
          .boolean()
          .optional()
          .describe(
            "run the project on this computer as a virtual device rather than on a board; it counts as a device"
          ),
        ...dryRunInput
      },
      run: async (session, input) => {
        const dir = resolve(input.dir)
        const files = await collectProject(dir)
        const virtual = input.virtual === true
        if (virtual && (input.serialNumber !== undefined || input.wifiNetwork !== undefined)) {
          throw new CliError(
            "a virtual device takes no serial number or Wi-Fi: it is named after its folder and uses this computer's network",
            "usage"
          )
        }
        const serial = virtual ? virtualSerial(dir) : input.serialNumber
        const target = serial === undefined ? {} : { serialNumber: serial }
        const dryRun = input.dryRun === true
        const state = (await client.send({ verb: "probe", ...target })) as ProbeResult
        let setup: Setup | undefined
        let provisioned: Provisioned | undefined
        const replaces = await deletedDevice(session, state)
        const unclaimed = !state.credential || replaces !== undefined
        if (unclaimed && virtual) {
          const scopeId = await pickScope(session, input.scopeId).catch((error: unknown) => {
            throw claimNeedsPlatform(error)
          })
          provisioned = { scopeId }
          if (!dryRun) {
            setup = await makeSetup(session, scopeId, undefined)
          }
        } else if (unclaimed) {
          // A board with no credential gets a fresh code each deploy, so an expired one never strands it.
          const scopeId = await pickScope(session, input.scopeId).catch((error: unknown) => {
            throw claimNeedsPlatform(error)
          })
          const keep = input.wifiNetwork === undefined ? state.wifiNetwork : undefined
          if (dryRun) {
            const network = keep ?? (await pickNetwork(input.wifiNetwork, options.lookup))
            provisioned = { scopeId, wifiNetwork: network }
          } else {
            const wifi = keep === undefined ? await resolveWifi(input.wifiNetwork) : undefined
            setup = await makeSetup(session, scopeId, wifi)
            provisioned = { scopeId, wifiNetwork: wifi?.ssid ?? keep ?? "" }
          }
        }
        if (provisioned !== undefined && replaces !== undefined) {
          provisioned = { ...provisioned, replaces }
          setup = setup === undefined ? undefined : { ...setup, replaceCredential: true }
        }
        // The SDK goes with the project, so the core installs this CLI's release however long
        // it has been running.
        const sdk = await loadSdk()
        const result = (await client.send({
          verb: "deploy",
          ...target,
          files: [...files, ...sdk.files].map((f) => ({
            path: f.path,
            data: Buffer.from(f.bytes).toString("base64")
          })),
          sdk: sdk.version,
          dryRun,
          ...(setup === undefined ? {} : { setup })
        })) as DeployResult
        const withProvisioned = provisioned === undefined ? result : { ...result, provisioned }
        if (dryRun) {
          return withProvisioned
        }
        const decisions = boardDecisions({
          firmware: result.flashed,
          sdk: sdk.version,
          scopeId: provisioned?.scopeId,
          wifiNetwork: provisioned?.wifiNetwork
        })
        return { ...withProvisioned, decisions }
      }
    }),
    defineTool({
      name: "board_logs",
      description:
        "Read what a running board has printed. Pass the previous reply's `next` as `after` to read on; `waitMs` waits for new output.",
      mutating: false,
      operations: [],
      local: true,
      input: {
        ...serialNumber,
        after: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("read output after this sequence number; 0 reads all that is kept"),
        waitMs: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_MS)
          .optional()
          .describe("how long to wait for output when none is new")
      },
      run: async (_session, input) =>
        logs(client, input.serialNumber, input.after ?? 0, input.waitMs ?? 0)
    }),
    defineTool({
      name: "board_console",
      description:
        "Type a line into a running board's MicroPython prompt and return what it prints. A line ending is added unless the input ends with a control character such as Ctrl-C.",
      mutating: true,
      operations: [],
      local: true,
      input: {
        ...serialNumber,
        input: z.string().min(1).describe("the line to type, e.g. `print(1 + 1)`"),
        waitMs: z
          .number()
          .int()
          .min(1)
          .max(MAX_WAIT_MS)
          .optional()
          .describe("how long to collect output; defaults to one second"),
        ...dryRunInput
      },
      run: async (_session, input) => {
        if (input.dryRun === true) {
          const board = pickRunning(await list(client), input.serialNumber)
          return { board, input: input.input }
        }
        return consoleExchange(client, input.serialNumber, input.input, input.waitMs ?? 1000)
      }
    }),
    defineTool({
      name: "release_board",
      description:
        "Let go of a board's serial port so another program, such as mpremote, esptool or a virtual machine, can use the board. The other board tools leave it alone until reconnect_board.",
      mutating: true,
      operations: [],
      local: true,
      input: { ...namedBoard, ...dryRunInput },
      run: async (_session, input) => {
        if (input.dryRun === true) {
          const board = pickBoard(await list(client), input.serialNumber)
          return { serialNumber: input.serialNumber, board }
        }
        return client.send({ verb: "release", serialNumber: input.serialNumber })
      }
    }),
    defineTool({
      name: "reconnect_board",
      description:
        "Take back a board given to another program with release_board, so the board tools can use it again.",
      mutating: true,
      operations: [],
      local: true,
      input: { ...namedBoard, ...dryRunInput },
      run: async (_session, input) => {
        if (input.dryRun === true) {
          return { serialNumber: input.serialNumber }
        }
        return client.send({ verb: "reconnect", serialNumber: input.serialNumber })
      }
    })
  ]
}

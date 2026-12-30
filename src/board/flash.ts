import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { CliError } from "../envelope.ts"
import { fillText, textsOf } from "../text.ts"
import { sameSerial } from "./discover.ts"
import {
  type BeforeErase,
  defaultEsp32FlashConfig,
  type Esp32Board,
  type Esp32FlashConfig,
  flashEsp32,
  flashEsp32Image,
  type ImageFlashResult,
  restartEsp32Sketch,
  type SketchRestart
} from "./esp32.ts"
import {
  defaultFirmwareConfig,
  type Firmware,
  type FirmwareConfig,
  loadFirmware,
  MICROPYTHON_PICO_2_W
} from "./firmware.ts"
import { findBoard } from "./gap.ts"
import { type Board, enterBootsel, listBoards, runCode } from "./pico.ts"
import { defaultRawReplConfig, type RawReplConfig } from "./raw-repl.ts"
import type { ControlSerialPort, SerialPort } from "./serial.ts"

const texts = textsOf("messages-board")

/** What flashing reaches for; the real machine by default. */
export type FlashConfig = {
  /** Lists the boards plugged in. */
  list: () => Promise<Board[]>
  open: (path: string) => Promise<SerialPort>
  /** Writes the UF2 file onto a BOOTSEL drive. */
  copy: (drive: string, bytes: Uint8Array) => Promise<void>
  firmware: FirmwareConfig
  repl: RawReplConfig
  /** How long a board may take to show up as a drive, or back as a serial port. */
  appear_timeout_ms: number
  poll_ms: number
  sleep: (ms: number) => Promise<void>
  /** How an ESP32 is flashed; without it only a Pico can be. */
  esp32?: Esp32FlashConfig
  /** Reads an image file; the file system by default. */
  read?: (path: string) => Promise<Uint8Array>
}

/** What a flash left on the board. */
export type FlashResult = {
  /** The serial port the board came back on. */
  port: string
  serialNumber?: string
  /** The MicroPython release now running, as the board reports it. */
  version: string
  /** The board's own description. */
  machine: string
}

const UF2_NAME = "MICROPYTHON.UF2"

type Running = Extract<Board, { state: "micropython" }>

/**
 * Copies a UF2 file onto a BOOTSEL drive. The board restarts as soon as it has the whole file,
 * so the drive can vanish before the copy returns; that counts as success.
 *
 * @param drive - where the drive is mounted
 * @param bytes - the UF2 file
 * @throws {CliError} when the copy fails while the drive is still there
 */
export async function copyToDrive(drive: string, bytes: Uint8Array): Promise<void> {
  try {
    await writeFile(join(drive, UF2_NAME), bytes)
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined
    if (code === "EIO" || code === "ENOENT" || code === "ENXIO") {
      return
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new CliError(fillText(texts["copy-failed"], { drive, reason }), "error")
  }
}

async function waitFor<T>(
  config: FlashConfig,
  late: string,
  find: (boards: Board[]) => T | undefined
): Promise<T> {
  const deadline = Date.now() + config.appear_timeout_ms
  for (;;) {
    const found = find(await config.list())
    if (found !== undefined) {
      return found
    }
    if (Date.now() >= deadline) {
      throw new CliError(late, "unavailable")
    }
    await config.sleep(config.poll_ms)
  }
}

/**
 * Whether a board is an ESP32, which esptool flashes, rather than a Pico.
 *
 * @param board - the board
 * @returns true for an ESP32
 */
export function isEsp32(board: Board): board is Esp32Board {
  return board.state === "esp32" || (board.state === "micropython" && board.family === "esp32")
}

/**
 * Picks the board a flash acts on: the one with `serialNumber`, or the only board, running, in
 * BOOTSEL, or an ESP32.
 *
 * @param boards - the boards plugged in
 * @param serialNumber - which board, when more than one is plugged in
 * @returns the board
 * @throws {CliError} when no board matches, or several are plugged in and none is named
 */
export function pickBoard(boards: Board[], serialNumber: string | undefined): Board {
  if (serialNumber !== undefined) {
    const board = boards.find(
      (b) => b.serialNumber !== undefined && sameSerial(b.serialNumber, serialNumber)
    )
    if (board === undefined) {
      throw new CliError(
        fillText(texts["board-not-plugged-in"], { serial: serialNumber }),
        "not_found"
      )
    }
    return board
  }
  // A blank board is what a flash or deploy that names no board is for.
  const blank = boards.filter((b) => b.state === "bootsel")
  if (blank.length === 1 && blank[0] !== undefined) {
    return blank[0]
  }
  const [only, ...others] = boards
  if (only === undefined) {
    throw new CliError(texts["no-board"], "not_found")
  }
  if (others.length > 0) {
    throw new CliError(fillText(texts["several-boards"], { count: String(boards.length) }), "usage")
  }
  return only
}

async function withPort<T>(
  config: FlashConfig,
  path: string,
  work: (port: SerialPort) => Promise<T>
): Promise<T> {
  // A board that has just restarted can refuse the first open for a moment.
  const deadline = Date.now() + config.appear_timeout_ms
  let port: SerialPort
  for (;;) {
    try {
      port = await config.open(path)
      break
    } catch (error) {
      if (Date.now() >= deadline) {
        throw error
      }
      await config.sleep(config.poll_ms)
    }
  }
  try {
    return await work(port)
  } finally {
    await port.close()
  }
}

/**
 * Puts MicroPython on a Pico 2 W or an ESP32 and checks it came back running that release. A
 * running Pico is restarted into BOOTSEL first; a blank one must already be in BOOTSEL. An ESP32
 * gets the build for its chip, whatever it ran before.
 *
 * @param config - what to reach for
 * @param serialNumber - which board, when more than one is plugged in
 * @param firmware - the build to flash
 * @param beforeErase - called just before an ESP32 is erased; throwing stops the flash
 * @returns the port, release and description the board came back with
 * @throws {CliError} when no single board is found, the download fails, or the board doesn't
 *   come back running the release
 */
export async function flashMicroPython(
  config: FlashConfig,
  serialNumber?: string,
  firmware: Firmware = MICROPYTHON_PICO_2_W,
  beforeErase?: BeforeErase
): Promise<FlashResult> {
  const { boards, board } = await findBoard(config, (found) => ({
    boards: found,
    board: pickBoard(found, serialNumber)
  }))
  if (isEsp32(board)) {
    if (config.esp32 === undefined) {
      throw new CliError(texts["esp32-flash-missing"], "error")
    }
    return flashEsp32(config.esp32, board, beforeErase)
  }
  // Fetch before restarting, so a failed download never leaves a board waiting in BOOTSEL.
  const bytes = await loadFirmware(firmware, config.firmware)
  let drive: string
  let serial: string | undefined
  if (board.state === "micropython") {
    serial = board.serialNumber
    // Another blank Pico's drive, which must not take this board's build. Listed after the download,
    // which can take long enough for one to be plugged in.
    const others = new Set(
      (await config.list()).flatMap((b) => (b.state === "bootsel" ? [b.drive] : []))
    )
    await withPort(config, board.port, async (port) => enterBootsel(port, config.repl))
    // On macOS the drive can fail to mount until the board is plugged in again.
    const late = texts["no-bootsel-drive"]
    drive = await waitFor(config, late, (boards) => {
      const found = boards.find(
        (b) =>
          b.state === "bootsel" &&
          (serial === undefined || b.serialNumber === undefined
            ? !others.has(b.drive)
            : sameSerial(b.serialNumber, serial))
      )
      return found?.state === "bootsel" ? found.drive : undefined
    })
  } else {
    ;({ drive, serialNumber: serial } = board)
  }
  // Without the board's ID, it is the one that wasn't running before.
  const before = new Set(
    boards.flatMap((b) => (b.state === "micropython" && b !== board ? [b.port] : []))
  )
  await config.copy(drive, bytes)
  const back = await waitFor(config, texts["not-running-micropython"], (boards) =>
    boards.find(
      (b): b is Running =>
        b.state === "micropython" &&
        (serial === undefined
          ? !before.has(b.port)
          : b.serialNumber !== undefined && sameSerial(b.serialNumber, serial))
    )
  )
  const reply = await withPort(config, back.port, async (port) =>
    runCode(port, "import os\nu = os.uname()\nprint(u.release)\nprint(u.machine)", config.repl)
  )
  const [version = "", machine = ""] = reply.trim().split(/\r?\n/)
  if (version !== firmware.version) {
    throw new CliError(
      fillText(texts["wrong-micropython"], { found: version, wanted: firmware.version }),
      "error"
    )
  }
  return {
    port: back.port,
    ...(back.serialNumber === undefined ? {} : { serialNumber: back.serialNumber }),
    version,
    machine: machine.trim()
  }
}

/**
 * Writes a whole-flash image, such as an Arduino sketch's merged binary, to an ESP32 at address 0,
 * erasing its flash first, and waits for the board to come back.
 *
 * @param config - what to reach for
 * @param serialNumber - which board, when more than one is plugged in
 * @param path - the image file
 * @param beforeErase - called just before the board is erased; throwing stops the flash
 * @returns the port and chip the board came back with
 * @throws {CliError} when no single board is found, it isn't an ESP32, or the image can't be
 *   read or isn't for the board's chip
 */
export async function flashImage(
  config: FlashConfig,
  serialNumber: string | undefined,
  path: string,
  beforeErase?: BeforeErase
): Promise<ImageFlashResult> {
  const board = await findBoard(config, (boards) => pickBoard(boards, serialNumber))
  if (!isEsp32(board)) {
    throw new CliError(texts["image-needs-esp32"], "usage")
  }
  if (config.esp32 === undefined) {
    throw new CliError(texts["esp32-flash-missing"], "error")
  }
  let image: Uint8Array
  try {
    image = new Uint8Array(await (config.read ?? readFile)(path))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new CliError(fillText(texts["read-image-failed"], { path, reason }), "usage")
  }
  return flashEsp32Image(config.esp32, board, image, beforeErase)
}

/**
 * Restarts an ESP32 running an Arduino sketch through its ROM, since the sketch has no REPL, and
 * waits for the sketch's port to come back.
 *
 * @param config - what to reach for
 * @param serialNumber - which board, when more than one is plugged in
 * @returns where the sketch came back
 * @throws {CliError} when no single board is found, or it isn't running a sketch
 */
export async function restartSketch(
  config: FlashConfig,
  serialNumber: string | undefined
): Promise<SketchRestart> {
  const board = await findBoard(config, (boards) => pickBoard(boards, serialNumber))
  if (!isEsp32(board)) {
    throw new CliError(texts["sketch-needs-esp32"], "usage")
  }
  if (config.esp32 === undefined) {
    throw new CliError(texts["sketch-restart-missing"], "error")
  }
  return restartEsp32Sketch(config.esp32, board)
}

/**
 * The real machine's flash settings, opening ports with `open`.
 *
 * @param open - opens a serial port
 * @returns the settings
 */
export function defaultFlashConfig(
  open: (path: string) => Promise<ControlSerialPort>
): FlashConfig {
  const list = async (): Promise<Board[]> => listBoards()
  return {
    esp32: defaultEsp32FlashConfig(list, open),
    list,
    open,
    copy: copyToDrive,
    firmware: defaultFirmwareConfig,
    repl: defaultRawReplConfig,
    appear_timeout_ms: 30000,
    poll_ms: 250,
    sleep: async (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  }
}

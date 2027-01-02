import { createHash } from "node:crypto"

import { ESPLoader, Transport } from "esptool-js"

import { CliError } from "../envelope.ts"
import { fillText, textsOf } from "../text.ts"
import { ESPRESSIF_VENDOR_ID, isArduinoSketchPort, sameSerial } from "./discover.ts"
import { defaultFirmwareConfig, type FirmwareConfig, loadPinned } from "./firmware.ts"
import type { FlashResult } from "./flash.ts"
import { findBoard } from "./gap.ts"
import { type Board, enterBootsel, runCode } from "./pico.ts"
import { defaultRawReplConfig, type RawReplConfig } from "./raw-repl.ts"
import { type ControlSerialPort, PortClosedError } from "./serial.ts"
import { type WebSerialInfo, WebSerialPort } from "./webserial.ts"

const texts = textsOf("messages-board")

/** The ESP32 chips deploy flashes, as esptool names them. */
export type Esp32Chip = "ESP32-S3" | "ESP32-C3" | "ESP32-C6"

/** A MicroPython build for one ESP32 chip, pinned by its checksum. */
export type Esp32Firmware = {
  chip: Esp32Chip
  /** The release, as `os.uname().release` reports it on the board. */
  version: string
  url: string
  /** The file's SHA-256, lowercase hex. */
  sha256: string
  /** The chip ID the image header names. */
  imageChipId: number
  /** The device SDK release a Qualithm build has frozen in; stock MicroPython has none. */
  frozenSdk?: string
}

const MICROPYTHON = "https://micropython.org/resources/firmware"
const QUALITHM_FIRMWARE = "https://github.com/qualithm/micropython-firmware/releases/download"

/** The MicroPython release deploy puts on every ESP32 chip. */
export const MICROPYTHON_ESP32_VERSION = "1.29.0"

/**
 * MicroPython 1.29.0 for each ESP32 chip, flashed whole at address 0. The C3 gets Qualithm's
 * build with the device SDK frozen in: stock MicroPython can't hold the SDK and a TLS handshake
 * in the C3's memory at once (qualithm/pm#3670).
 */
export const MICROPYTHON_ESP32: Readonly<Record<Esp32Chip, Esp32Firmware>> = {
  "ESP32-S3": {
    chip: "ESP32-S3",
    version: MICROPYTHON_ESP32_VERSION,
    url: `${MICROPYTHON}/ESP32_GENERIC_S3-20260824-v1.29.0.bin`,
    sha256: "1dd9dcd27ba2d6a1cb7f7b49a063f46d3d807d68b0151161233920228285e300",
    imageChipId: 9
  },
  "ESP32-C3": {
    chip: "ESP32-C3",
    version: MICROPYTHON_ESP32_VERSION,
    url: `${QUALITHM_FIRMWARE}/0.6.0/micropython-firmware-0.6.0-esp32c3-unsigned.bin`,
    sha256: "7a0a83817020ebe3c5db29079558207da8f40f3ff025c2913a6a094b0bd12e49",
    imageChipId: 5,
    frozenSdk: "0.17.0"
  },
  "ESP32-C6": {
    chip: "ESP32-C6",
    version: MICROPYTHON_ESP32_VERSION,
    url: `${MICROPYTHON}/ESP32_GENERIC_C6-20260824-v1.29.0.bin`,
    sha256: "3688ba4e2c3949e639f5772e99fdb0efa1258b162a496133f78c108434195c89",
    imageChipId: 13
  }
}

const IMAGE_MAGIC = 0xe9
const IMAGE_CHIP_ID_OFFSET = 12

/**
 * Checks that bytes are an ESP application image built for a chip.
 *
 * @param bytes - the image
 * @param chipId - the chip ID its header must name
 * @throws {CliError} when it isn't an image, or is for another chip
 */
export function checkEspImage(bytes: Uint8Array, chipId: number): void {
  if (bytes.length < IMAGE_CHIP_ID_OFFSET + 2 || bytes[0] !== IMAGE_MAGIC) {
    throw new CliError(texts["not-esp32-image"], "error")
  }
  const found = new DataView(bytes.buffer, bytes.byteOffset).getUint16(IMAGE_CHIP_ID_OFFSET, true)
  if (found !== chipId) {
    throw new CliError(fillText(texts["image-for-another-chip"], { chip: String(found) }), "error")
  }
}

/**
 * Returns an ESP32 firmware file's bytes, from the cache or by downloading it, checked against
 * the pinned checksum and as an image for its chip.
 *
 * @param firmware - the build
 * @param config - cache folder and download
 * @returns the verified bytes
 * @throws {CliError} when the download fails or doesn't match
 */
export async function loadEsp32Firmware(
  firmware: Esp32Firmware,
  config: FirmwareConfig = defaultFirmwareConfig
): Promise<Uint8Array> {
  const pinned = {
    label: fillText(texts["firmware-for-chip"], { version: firmware.version, chip: firmware.chip }),
    url: firmware.url,
    sha256: firmware.sha256,
    ext: ".bin"
  }
  return loadPinned(pinned, config, (bytes) => {
    checkEspImage(bytes, firmware.imageChipId)
  })
}

/** An ESP32's ROM bootloader, reached over its serial port. */
export type RomLoader = {
  /**
   * Resets the chip into its ROM and identifies it.
   *
   * @returns the chip's name, e.g. `ESP32-C3`
   */
  connect: () => Promise<string>
  /** Reads the chip's own ID, as `machine.unique_id()` gives it: lowercase hex. */
  id: () => Promise<string>
  /** The flash's size in bytes, or undefined when the chip doesn't say. */
  size: () => Promise<number | undefined>
  /** Reads `size` bytes of flash at `address`. */
  read: (address: number, size: number) => Promise<Uint8Array>
  /** Erases the flash and writes an image at address 0, verifying it. */
  write: (image: Uint8Array) => Promise<void>
  /** Restarts the chip into what it now holds. */
  restart: () => Promise<void>
  /** Lets go of the port. */
  close: () => Promise<void>
}

// The S3 keeps a latch forcing download mode after MicroPython's machine.bootloader(), which a
// chip reset keeps; esptool clears it before restarting.
const S3_OPTION1_REG = 0x6000812c
const S3_FORCE_DOWNLOAD_BOOT = 0x1
// esptool-js's own hard reset only drops RTS; raise it first to pull EN low, as esptool does.
const RESTART = "D0|R1|W100|R0"
const FLASH_BAUD = 921600
const ROM_BAUD = 115200

/**
 * The ROM bootloader through esptool-js.
 *
 * @param port - the board's open port
 * @param info - its USB identity, which picks the reset esptool-js uses
 * @returns the loader
 */
export function esptoolRom(port: ControlSerialPort, info: WebSerialInfo): RomLoader {
  const web = new WebSerialPort(port, info)
  // esptool-js types its port as the browser's; the shim is the part of it esptool-js uses.
  const transport = new Transport(web)
  const silent = { clean: () => undefined, writeLine: () => undefined, write: () => undefined }
  const loader = new ESPLoader({
    transport,
    baudrate: FLASH_BAUD,
    romBaudrate: ROM_BAUD,
    terminal: silent
  })
  return {
    connect: async () => {
      await loader.main()
      return loader.chip.CHIP_NAME
    },
    id: async () => (await loader.chip.readMac(loader)).replaceAll(":", "").toLowerCase(),
    size: async () => {
      const megabytes = /^(\d+)MB$/.exec((await loader.detectFlashSize()) ?? "")?.[1]
      return megabytes === undefined ? undefined : Number(megabytes) * 1024 * 1024
    },
    read: async (address, size) => loader.readFlash(address, size),
    write: async (image) =>
      loader.writeFlash({
        fileArray: [{ data: image, address: 0 }],
        flashMode: "keep",
        flashFreq: "keep",
        flashSize: "keep",
        eraseAll: true,
        compress: true,
        calculateMD5Hash: (bytes) => createHash("md5").update(bytes).digest("hex")
      }),
    restart: async () => {
      if (loader.chip.CHIP_NAME === "ESP32-S3") {
        await loader.writeReg(S3_OPTION1_REG, 0, S3_FORCE_DOWNLOAD_BOOT)
      }
      await loader.after("custom_reset", false, RESTART)
    },
    close: async () => transport.disconnect()
  }
}

/** How often to try again when a chip on its own USB leaves before its ROM answers. */
const ROM_RETRIES = 3

/** What flashing an ESP32 reaches for; the real machine by default. */
export type Esp32FlashConfig = {
  list: () => Promise<Board[]>
  open: (path: string) => Promise<ControlSerialPort>
  rom: (port: ControlSerialPort, info: WebSerialInfo) => RomLoader
  /** The build for each chip, by the name the ROM gives. */
  builds: Readonly<Record<string, Esp32Firmware>>
  firmware: FirmwareConfig
  repl: RawReplConfig
  /** How long a board may take to come back on USB. */
  appear_timeout_ms: number
  poll_ms: number
  sleep: (ms: number) => Promise<void>
}

/** An ESP32 board as `listBoards` reports it: its firmware unknown, or running MicroPython. */
export type Esp32Board =
  | Extract<Board, { state: "esp32" }>
  | (Extract<Board, { state: "micropython" }> & { family: "esp32" })

const vid = (hex: string | undefined): number | undefined =>
  hex === undefined ? undefined : Number.parseInt(hex, 16)

function matches(board: Esp32Board, other: Board): boolean {
  if (other.state === "bootsel") {
    return false
  }
  if (board.serialNumber !== undefined && other.serialNumber !== undefined) {
    return sameSerial(board.serialNumber, other.serialNumber)
  }
  return other.port === board.port
}

async function waitFor<T>(
  config: Esp32FlashConfig,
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

async function withPort<T>(
  config: Esp32FlashConfig,
  path: string,
  work: (port: ControlSerialPort) => Promise<T>
): Promise<T> {
  // A board that has just restarted can refuse the first open for a moment.
  const deadline = Date.now() + config.appear_timeout_ms
  let port: ControlSerialPort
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

const UNAME = "import os\nu = os.uname()\nprint(u.release)\nprint(u.machine)"

/**
 * Asks a just-flashed board what it runs. A board behind a USB bridge stays on USB through the
 * restart, and MicroPython's first boot formats its filesystem before the REPL answers, so this
 * asks until the board answers or the wait runs out.
 */
async function answer(config: Esp32FlashConfig, path: string): Promise<string> {
  const deadline = Date.now() + config.appear_timeout_ms
  for (;;) {
    try {
      return await withPort(config, path, async (port) => runCode(port, UNAME, config.repl))
    } catch (error) {
      if (!(error instanceof CliError) || Date.now() >= deadline) {
        throw error
      }
      await config.sleep(config.poll_ms)
    }
  }
}

/**
 * Puts MicroPython on an ESP32-S3, C3 or C6 and checks it came back running that release.
 * Erases the whole flash, so the board's files go too.
 *
 * @param config - what to reach for
 * @param board - the board
 * @param beforeErase - called just before the erase; throwing leaves the board as it was
 * @returns the port, release and description the board came back with
 * @throws {CliError} when the chip isn't one deploy supports, the download or write fails, or
 *   the board doesn't come back running the release
 */
export async function flashEsp32(
  config: Esp32FlashConfig,
  board: Esp32Board,
  beforeErase?: BeforeErase
): Promise<FlashResult> {
  const target = await reachRom(config, board)
  const firmware = await withRom(config, target, async (write, chip, rom) => {
    const build = config.builds[chip]
    if (build === undefined) {
      throw new CliError(fillText(texts["chip-unsupported"], { chip }), "usage")
    }
    const image = await loadEsp32Firmware(build, config.firmware)
    await beforeErase?.({ id: await rom.id(), holdsFiles: async () => holdsFiles(rom) })
    await write(image)
    return build
  })
  const back = await waitFor(config, texts["not-running-micropython"], (boards) =>
    boards.find(
      (b): b is Extract<Board, { state: "micropython" | "esp32" }> =>
        b.state !== "bootsel" && matches(target, b)
    )
  )
  const reply = await answer(config, back.port)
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

/** The chip ID an application image's header names, by the name the ROM gives the chip. */
const IMAGE_CHIP_IDS: Readonly<Record<string, number>> = Object.fromEntries(
  Object.values(MICROPYTHON_ESP32).map((f) => [f.chip, f.imageChipId])
)

/** What writing an image left on an ESP32. */
export type ImageFlashResult = {
  /** The serial port the board came back on. */
  port: string
  serialNumber?: string
  /** The chip, as its ROM names it. */
  chip: string
  /** How many bytes were written. */
  bytes: number
}

/**
 * Writes a whole-flash image, such as an Arduino sketch's merged binary, to an ESP32-S3, C3 or C6
 * at address 0, and waits for the board to come back. Erases the whole flash first.
 *
 * @param config - what to reach for
 * @param board - the board
 * @param image - the image's bytes
 * @param beforeErase - called just before the erase; throwing leaves the board as it was
 * @returns the port and chip the board came back with
 * @throws {CliError} when the chip isn't one deploy supports, the image isn't for it, or the
 *   board doesn't come back
 */
export async function flashEsp32Image(
  config: Esp32FlashConfig,
  board: Esp32Board,
  image: Uint8Array,
  beforeErase?: BeforeErase
): Promise<ImageFlashResult> {
  checkWholeFlash(image)
  const target = await reachRom(config, board)
  const chip = await withRom(config, target, async (write, name, rom) => {
    const chipId = IMAGE_CHIP_IDS[name]
    if (chipId === undefined) {
      throw new CliError(fillText(texts["chip-unsupported"], { chip: name }), "usage")
    }
    checkEspImage(image, chipId)
    await beforeErase?.({ id: await rom.id(), holdsFiles: async () => holdsFiles(rom) })
    await write(image)
    return name
  })
  // A sketch restarted into the ROM by a touch comes back on its own port once the image runs;
  // any other board may come back under the ROM's identity, or off USB entirely.
  const left = (b: Board): boolean =>
    !(board.state === "esp32" && isArduinoSketchPort(board)) ||
    !(
      b.state === "esp32" &&
      target.state === "esp32" &&
      b.port === target.port &&
      b.vendorId === target.vendorId &&
      b.productId === target.productId
    )
  const back = await waitFor(config, texts["not-back-after-flash"], (boards) =>
    boards.find(
      (b): b is Extract<Board, { state: "micropython" | "esp32" }> =>
        b.state !== "bootsel" && matches(target, b) && left(b)
    )
  )
  return {
    port: back.port,
    ...(back.serialNumber === undefined ? {} : { serialNumber: back.serialNumber }),
    chip,
    bytes: image.length
  }
}

const TOUCH_BAUD = 1200
const PARTITION_TABLE_OFFSET = 0x8000
const PARTITION_MAGIC = [0xaa, 0x50]

const PARTITION_TABLE_BYTES = 0xc00
const PARTITION_ENTRY_BYTES = 32
/** The partition older MicroPython lists for its files; a newer one leaves them unlisted. */
const FILES_PARTITION = "vfs"
/** The filesystem's first two blocks, each of which names it. */
const FILES_HEAD_BYTES = 0x2000
/** What littlefs writes near the start of each of its first two blocks. */
const LITTLEFS_NAME = "littlefs"
const FAT_SIGNATURE_OFFSET = 510

/** The chip a flash is about to erase. */
export type EraseTarget = {
  /** The chip's own ID, as `machine.unique_id()` gives it: lowercase hex. */
  id: string
  /** Whether its flash holds a MicroPython filesystem, read or not. */
  holdsFiles: () => Promise<boolean>
}

/** Called once a flash is ready to write, just before it erases the chip; throwing stops it. */
export type BeforeErase = (target: EraseTarget) => Promise<void>

/**
 * Whether the flash holds a MicroPython filesystem. A board can run MicroPython and not answer,
 * so its silence alone doesn't say it is blank.
 */
async function holdsFiles(rom: RomLoader): Promise<boolean> {
  const table = Buffer.from(await rom.read(PARTITION_TABLE_OFFSET, PARTITION_TABLE_BYTES))
  const starts: number[] = []
  let end = 0
  for (let at = 0; at + PARTITION_ENTRY_BYTES <= table.length; at += PARTITION_ENTRY_BYTES) {
    if (table[at] !== PARTITION_MAGIC[0] || table[at + 1] !== PARTITION_MAGIC[1]) {
      break
    }
    const start = table.readUInt32LE(at + 4)
    end = Math.max(end, start + table.readUInt32LE(at + 8))
    if (table.toString("latin1", at + 12, at + 28).startsWith(`${FILES_PARTITION}\0`)) {
      starts.push(start)
    }
  }
  if (end === 0) {
    return false
  }
  // Newer MicroPython keeps its files in whatever follows the last partition, listed nowhere.
  starts.push(end)
  const size = await rom.size()
  for (const start of starts) {
    if (size === undefined || start + FILES_HEAD_BYTES <= size) {
      const head = Buffer.from(await rom.read(start, FILES_HEAD_BYTES))
      const fat = head.readUInt16LE(FAT_SIGNATURE_OFFSET) === 0xaa55
      if (fat || head.includes(LITTLEFS_NAME)) {
        return true
      }
    }
  }
  return false
}

/**
 * Checks that an image holds the whole flash, bootloader and partition table included, as one
 * written at address 0 must: an app image alone would leave the board unable to boot.
 *
 * @param image - the image
 * @throws {CliError} when it has no partition table where the bootloader expects one
 */
export function checkWholeFlash(image: Uint8Array): void {
  if (
    image[PARTITION_TABLE_OFFSET] !== PARTITION_MAGIC[0] ||
    image[PARTITION_TABLE_OFFSET + 1] !== PARTITION_MAGIC[1]
  ) {
    throw new CliError(texts["image-not-whole-flash"], "usage")
  }
}

/**
 * Restarts a board into its ROM bootloader when its USB port can't: MicroPython is asked, and an
 * Arduino sketch's port takes a 1200-baud touch. Other ports reach the ROM by esptool's reset.
 */
async function reachRom(config: Esp32FlashConfig, board: Esp32Board): Promise<Esp32Board> {
  if (board.state === "micropython") {
    // MicroPython's own USB port can't reset the chip, so ask MicroPython for the ROM.
    await withPort(config, board.port, async (port) => enterBootsel(port, config.repl))
  } else if (isArduinoSketchPort(board)) {
    // The sketch restarts into the ROM when its port drops DTR at 1200 baud, and can leave USB
    // before the drop returns.
    await withPort(config, board.port, async (port) => {
      await port.setSignals({ dtr: true })
      await port.setBaudRate(TOUCH_BAUD)
      try {
        await port.setSignals({ dtr: false })
      } catch (error) {
        if (!(error instanceof PortClosedError)) {
          throw error
        }
      }
    })
  } else {
    return board
  }
  return waitFor(config, texts["not-in-bootloader"], (boards) =>
    boards.find(
      (b): b is Extract<Board, { state: "esp32" }> =>
        b.state === "esp32" && !isArduinoSketchPort(b) && matches(board, b)
    )
  )
}

/**
 * Resets a board into its ROM bootloader and identifies the chip. A port behind a USB bridge may
 * be any device that bridge serves, so one that never answers as an ESP32's ROM is refused
 * before anything is written.
 */
async function connectRom(rom: RomLoader, port: string): Promise<string> {
  try {
    return await rom.connect()
  } catch (error) {
    if (error instanceof CliError) {
      throw error
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new CliError(
      fillText(texts["bootloader-no-answer"], { port, reason: reason.toLowerCase() }),
      "error"
    )
  }
}

/** The USB identity the ROM loader is told, where the port gives one. */
function romInfo(target: Esp32Board): WebSerialInfo {
  const info: WebSerialInfo = {}
  if (target.state === "esp32") {
    const usbVendorId = vid(target.vendorId)
    const usbProductId = vid(target.productId)
    Object.assign(
      info,
      usbVendorId === undefined ? {} : { usbVendorId },
      usbProductId === undefined ? {} : { usbProductId }
    )
  }
  return info
}

/** Where a restarted sketch came back. */
export type SketchRestart = { port: string; serialNumber?: string }

/**
 * Restarts an Arduino sketch, whose port has no REPL to ask: a 1200-baud touch takes the board to
 * its ROM, the ROM restarts it, and the sketch comes back on its own port.
 *
 * @param config - what to reach for
 * @param board - the board, on its sketch's port
 * @returns where the sketch came back
 * @throws {CliError} when the board isn't running a sketch, or the sketch doesn't come back
 */
export async function restartEsp32Sketch(
  config: Esp32FlashConfig,
  board: Esp32Board
): Promise<SketchRestart> {
  if (!(board.state === "esp32" && isArduinoSketchPort(board))) {
    throw new CliError(texts["not-a-sketch"], "usage")
  }
  const rom = await reachRom(config, board)
  await withPort(config, rom.port, async (port) => {
    const loader = config.rom(port, romInfo(rom))
    try {
      await connectRom(loader, rom.port)
      await loader.restart()
    } finally {
      await loader.close()
    }
  })
  const back = await waitFor(config, texts["sketch-not-back"], (boards) =>
    boards.find(
      (b): b is Extract<Board, { state: "esp32" }> =>
        b.state === "esp32" && isArduinoSketchPort(b) && matches(board, b)
    )
  )
  return {
    port: back.port,
    ...(back.serialNumber === undefined ? {} : { serialNumber: back.serialNumber })
  }
}

/**
 * Connects to a board's ROM, runs `work` with the chip's name and a way to write the flash, and
 * restarts the board afterwards, unless a write failed.
 */
async function withRom<T>(
  config: Esp32FlashConfig,
  target: Esp32Board,
  work: (write: (image: Uint8Array) => Promise<void>, chip: string, rom: RomLoader) => Promise<T>
): Promise<T> {
  let at = target
  const ownUsb = target.state === "esp32" && target.vendorId === ESPRESSIF_VENDOR_ID
  const reached = new Set<"port" | "rom">()
  const attempt = async (): Promise<T> =>
    withPort(config, at.port, async (port) => {
      reached.add("port")
      const rom = config.rom(port, romInfo(at))
      try {
        const chip = await connectRom(rom, at.port)
        reached.add("rom")
        // On its own USB a chip's serial number is its ID. A long wait for the port to open could
        // have ended on another board, so ask before anything is erased.
        if (
          ownUsb &&
          target.serialNumber !== undefined &&
          !sameSerial(await rom.id(), target.serialNumber)
        ) {
          await rom.restart()
          throw new CliError(textsOf("messages-core")["flash-another-board"], "conflict")
        }
        const state = { writing: false }
        const write = async (image: Uint8Array): Promise<void> => {
          state.writing = true
          await rom.write(image)
        }
        let result: T
        try {
          result = await work(write, chip, rom)
        } catch (error) {
          // A failed write leaves the board half-written in its ROM, where a retry finds it.
          if (!state.writing) {
            await rom.restart()
          }
          throw error
        }
        await rom.restart()
        return result
      } finally {
        await rom.close()
      }
    })
  // A wiped chip on its own USB restarts over and over, and can leave USB before the ROM answers.
  // Nothing is written until it has, so another try is safe.
  for (let left = ownUsb ? ROM_RETRIES : 0; ; left -= 1) {
    reached.delete("port")
    try {
      return await attempt()
    } catch (error) {
      // A port that never opened has already had its own long wait.
      if (reached.has("rom") || !reached.has("port") || left <= 0) {
        throw error
      }
      await config.sleep(config.poll_ms)
      // By its serial number: another board can have taken its port meanwhile.
      at = await findBoard(config, (boards) => {
        const back = boards.find(
          (b): b is Extract<Board, { state: "esp32" }> => b.state === "esp32" && matches(target, b)
        )
        if (back === undefined) {
          throw new CliError(texts["no-board"], "not_found")
        }
        return back
      }).catch(() => {
        throw error
      })
    }
  }
}

/**
 * The real machine's ESP32 flash settings.
 *
 * @param list - lists the boards plugged in
 * @param open - opens a serial port
 * @returns the settings
 */
export function defaultEsp32FlashConfig(
  list: () => Promise<Board[]>,
  open: (path: string) => Promise<ControlSerialPort>
): Esp32FlashConfig {
  return {
    list,
    open,
    rom: esptoolRom,
    builds: MICROPYTHON_ESP32,
    firmware: defaultFirmwareConfig,
    repl: defaultRawReplConfig,
    appear_timeout_ms: 30000,
    poll_ms: 250,
    sleep: async (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  }
}

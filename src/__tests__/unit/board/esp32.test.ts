import { createHash, randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import {
  checkEspImage,
  defaultEsp32FlashConfig,
  type Esp32Board,
  type Esp32Firmware,
  type Esp32FlashConfig,
  esptoolRom,
  flashEsp32,
  flashEsp32Image,
  loadEsp32Firmware,
  MICROPYTHON_ESP32,
  MICROPYTHON_ESP32_VERSION,
  restartEsp32Sketch,
  type RomLoader
} from "../../../board/esp32.ts"
import type { Board } from "../../../board/pico.ts"
import { defaultRawReplConfig } from "../../../board/raw-repl.ts"
import { DEVICE_SDK } from "../../../board/sdk.ts"
import { type ControlSerialPort, PortClosedError } from "../../../board/serial.ts"
import { CliError } from "../../../envelope.ts"
import { FakeBoard } from "./fake-board.ts"

const loader = vi.hoisted(() => ({
  calls: [] as string[],
  chip: "ESP32-S3",
  size: undefined as string | undefined
}))

vi.mock("esptool-js", () => ({
  Transport: class {
    readonly device: unknown
    constructor(device: unknown) {
      this.device = device
    }
    async disconnect(): Promise<void> {
      loader.calls.push("disconnect")
      return Promise.resolve()
    }
  },
  ESPLoader: class {
    readonly chip = {
      CHIP_NAME: loader.chip,
      readMac: async () => Promise.resolve("44:1B:F6:F5:52:1C")
    }
    async detectFlashSize(): Promise<string | undefined> {
      return Promise.resolve(loader.size)
    }
    async readFlash(address: number, size: number): Promise<Uint8Array> {
      return Promise.resolve(new Uint8Array([address, size]))
    }
    async main(): Promise<string> {
      loader.calls.push("main")
      return Promise.resolve(loader.chip)
    }
    async writeFlash(options: {
      fileArray: { data: Uint8Array; address: number }[]
      eraseAll: boolean
      calculateMD5Hash: (b: Uint8Array) => string
    }): Promise<void> {
      const [file] = options.fileArray
      loader.calls.push(
        `write ${String(file?.address)} ${String(options.eraseAll)} ${options.calculateMD5Hash(new Uint8Array([1]))}`
      )
      return Promise.resolve()
    }
    async writeReg(addr: number, value: number, mask: number): Promise<void> {
      loader.calls.push(`reg 0x${addr.toString(16)} ${String(value)} ${String(mask)}`)
      return Promise.resolve()
    }
    async after(mode: string, _otg: boolean, sequence: string): Promise<void> {
      loader.calls.push(`after ${mode} ${sequence}`)
      return Promise.resolve()
    }
  }
}))

/** An ESP application image header naming a chip. */
function image(chipId: number, size = 64): Uint8Array {
  const bytes = new Uint8Array(size)
  bytes[0] = 0xe9
  new DataView(bytes.buffer).setUint16(12, chipId, true)
  return bytes
}

const C3_IMAGE = image(5)

/** A whole-flash image for a chip: an image header at 0 and a partition table at 0x8000. */
function whole(chipId: number): Uint8Array {
  const bytes = image(chipId, 0x8010)
  bytes[0x8000] = 0xaa
  bytes[0x8001] = 0x50
  return bytes
}
const C3: Esp32Firmware = {
  ...MICROPYTHON_ESP32["ESP32-C3"],
  sha256: createHash("sha256").update(C3_IMAGE).digest("hex")
}
const UNAME = "import os\nu = os.uname()\nprint(u.release)\nprint(u.machine)"
const BOOTLOADER = "import machine\nmachine.bootloader()"

const bridge = (serialNumber = "54FC019337"): Board => ({
  state: "esp32",
  port: "/dev/cu.usbserial-1",
  serialNumber,
  vendorId: "1a86",
  productId: "55d4"
})

type Rig = {
  config: Esp32FlashConfig
  lists: Board[][]
  roms: string[]
  infos: unknown[]
  boards: FakeBoard[]
}

function rig(
  chip = "ESP32-C3",
  release = "1.29.0",
  romOverrides: Partial<RomLoader> = {},
  unameFailures = 0
): Rig {
  const lists: Board[][] = []
  const roms: string[] = []
  const infos: unknown[] = []
  const boards: FakeBoard[] = []
  let failures = unameFailures
  const config: Esp32FlashConfig = {
    list: async () => Promise.resolve((lists.length > 1 ? lists.shift() : lists[0]) ?? []),
    open: async (): Promise<ControlSerialPort> => {
      const answers = failures === 0
      if (!answers) {
        failures--
      }
      const board = new FakeBoard({
        [BOOTLOADER]: "silent",
        [UNAME]: { stdout: `${release}\r\nESP32C3 module with ESP32-C3\r\n` }
      })
      board.answers = answers
      boards.push(board)
      return Promise.resolve(board)
    },
    rom: (_port, info) => {
      infos.push(info)
      return {
        connect: async () => {
          roms.push("connect")
          return Promise.resolve(chip)
        },
        id: async () => Promise.resolve("48ca432f08a8"),
        size: async () => Promise.resolve(0x400000),
        read: async (_address, size) => Promise.resolve(new Uint8Array(size).fill(0xff)),
        write: async (bytes) => {
          roms.push(`write ${String(bytes.length)}`)
          return Promise.resolve()
        },
        restart: async () => {
          roms.push("restart")
          return Promise.resolve()
        },
        close: async () => {
          roms.push("close")
          return Promise.resolve()
        },
        ...romOverrides
      }
    },
    builds: { "ESP32-C3": C3 },
    firmware: {
      cache_dir: join(tmpdir(), `qualithm-esp32-${randomUUID()}`),
      fetch: async () => Promise.resolve(new Response(C3_IMAGE))
    },
    repl: { ...defaultRawReplConfig, chunk_pause_ms: 0, enter_timeout_ms: 100 },
    appear_timeout_ms: 300,
    poll_ms: 1,
    sleep: async (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  }
  return { config, lists, roms, infos, boards }
}

describe("checkEspImage", () => {
  it("accepts an image for the chip", () => {
    expect(() => {
      checkEspImage(image(9), 9)
    }).not.toThrow()
  })

  it("refuses bytes that aren't an image, or name another chip", () => {
    expect(() => {
      checkEspImage(new Uint8Array(4), 9)
    }).toThrow("the firmware isn't an ESP32 image")
    expect(() => {
      checkEspImage(new Uint8Array(64), 9)
    }).toThrow("isn't an ESP32 image")
    expect(() => {
      checkEspImage(image(5), 9)
    }).toThrow("the firmware is for another chip: its header names chip 5")
  })
})

describe("MICROPYTHON_ESP32", () => {
  it("pins one release for every chip, each naming its chip", () => {
    for (const [chip, build] of Object.entries(MICROPYTHON_ESP32)) {
      expect(build.chip).toBe(chip)
      expect(build.version).toBe(MICROPYTHON_ESP32_VERSION)
      expect(build.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(build.url).toMatch(
        build.frozenSdk === undefined
          ? /^https:\/\/micropython\.org\/.*-v1\.29\.0\.bin$/
          : /^https:\/\/github\.com\/qualithm\/micropython-firmware\/releases\/download\//
      )
    }
  })

  it("puts Qualithm's build, with the SDK deploy installs frozen in, on the C3 alone", () => {
    expect(MICROPYTHON_ESP32["ESP32-C3"].frozenSdk).toBe(DEVICE_SDK.version)
    expect(MICROPYTHON_ESP32["ESP32-S3"].frozenSdk).toBeUndefined()
    expect(MICROPYTHON_ESP32["ESP32-C6"].frozenSdk).toBeUndefined()
  })
})

describe("loadEsp32Firmware", () => {
  it("downloads, checks and caches the image", async () => {
    const r = rig()
    await expect(loadEsp32Firmware(C3, r.config.firmware)).resolves.toEqual(C3_IMAGE)
  })

  it("refuses an image for another chip", async () => {
    const other = image(9)
    const build = { ...C3, sha256: createHash("sha256").update(other).digest("hex") }
    const firmware = {
      cache_dir: join(tmpdir(), `qualithm-esp32-${randomUUID()}`),
      fetch: async () => Promise.resolve(new Response(other))
    }
    await expect(loadEsp32Firmware(build, firmware)).rejects.toThrow("for another chip")
  })
})

describe("flashEsp32", () => {
  it("flashes an ESP32 behind a USB bridge and checks it came back running the release", async () => {
    const r = rig()
    r.lists.push([bridge()])
    const result = await flashEsp32(r.config, bridge() as Esp32Board)
    expect(result).toEqual({
      port: "/dev/cu.usbserial-1",
      serialNumber: "54FC019337",
      version: "1.29.0",
      machine: "ESP32C3 module with ESP32-C3"
    })
    expect(r.roms).toEqual(["connect", `write ${String(C3_IMAGE.length)}`, "restart", "close"])
    expect(r.infos).toEqual([{ usbVendorId: 0x1a86, usbProductId: 0x55d4 }])
    expect(r.boards.every((b) => b.closed)).toBe(true)
  })

  it("asks an ESP32-S3's MicroPython for the bootloader, then finds it by its ROM serial", async () => {
    const r = rig("ESP32-C3", "1.29.0", {
      id: async () => Promise.resolve("441bf6f5521c")
    })
    const s3: Board = {
      state: "micropython",
      port: "/dev/cu.usbmodem1",
      serialNumber: "441bf6f5521c0000",
      family: "esp32"
    }
    const rom: Board = {
      state: "esp32",
      port: "/dev/cu.usbmodem1",
      serialNumber: "44:1B:F6:F5:52:1C",
      vendorId: "303a",
      productId: "1001"
    }
    r.lists.push([s3], [rom], [s3])
    await expect(flashEsp32(r.config, s3 as Esp32Board)).resolves.toMatchObject({
      serialNumber: "441bf6f5521c0000",
      version: "1.29.0"
    })
    expect(r.boards[0]?.ran).toEqual([BOOTLOADER])
    expect(r.infos).toEqual([{ usbVendorId: 0x303a, usbProductId: 0x1001 }])
  })

  it("matches a board without a serial number by its port", async () => {
    const r = rig()
    const bare: Board = {
      state: "esp32",
      port: "/dev/ttyUSB0",
      vendorId: "1a86",
      productId: "55d4"
    }
    r.lists.push([bare])
    await expect(flashEsp32(r.config, bare as Esp32Board)).resolves.toMatchObject({
      port: "/dev/ttyUSB0"
    })
  })

  it("keeps asking a board that formats its filesystem on first boot", async () => {
    const r = rig("ESP32-C3", "1.29.0", {}, 1)
    r.lists.push([bridge()])
    await expect(flashEsp32(r.config, bridge() as Esp32Board)).resolves.toMatchObject({
      version: "1.29.0"
    })
  })

  it("gives up when the board never answers after the flash", async () => {
    const r = rig("ESP32-C3", "1.29.0", {}, 1000)
    r.lists.push([bridge()])
    await expect(flashEsp32(r.config, bridge() as Esp32Board)).rejects.toThrow(
      "the board didn't answer in time"
    )
  })

  it("refuses a chip it has no build for and restarts it as it was", async () => {
    const r = rig("ESP32-H2")
    r.lists.push([bridge()])
    await expect(flashEsp32(r.config, bridge() as Esp32Board)).rejects.toMatchObject({
      code: "usage",
      message: "the board is an ESP32-H2: plug in an ESP32-S3, ESP32-C3 or ESP32-C6"
    })
    expect(r.roms).toEqual(["connect", "restart", "close"])
  })

  it("never writes to a device behind a bridge that doesn't answer as an ESP32's ROM", async () => {
    const r = rig("ESP32-C3", "1.29.0", {
      connect: async () => {
        r.roms.push("connect")
        return Promise.reject(new Error("Failed to connect with the device"))
      }
    })
    const cp210x: Board = {
      state: "esp32",
      port: "/dev/cu.usbserial-1",
      vendorId: "10c4",
      productId: "ea60"
    }
    r.lists.push([cp210x])
    await expect(flashEsp32(r.config, cp210x as Esp32Board)).rejects.toMatchObject({
      code: "error",
      message:
        "the device on /dev/cu.usbserial-1 didn't answer as an ESP32's bootloader, so nothing was written: failed to connect with the device"
    })
    await expect(flashEsp32Image(r.config, cp210x as Esp32Board, whole(5))).rejects.toThrow(
      "nothing was written"
    )
    expect(r.roms).toEqual(["connect", "close", "connect", "close"])
    expect(r.infos).toEqual([
      { usbVendorId: 0x10c4, usbProductId: 0xea60 },
      { usbVendorId: 0x10c4, usbProductId: 0xea60 }
    ])
    expect(r.boards.every((b) => b.closed)).toBe(true)
  })

  it("passes on the ROM's own refusal, and one that isn't an Error, without writing", async () => {
    const refusal = new CliError("the port is busy", "conflict")
    const r = rig("ESP32-C3", "1.29.0", {
      connect: async () => Promise.reject(refusal)
    })
    r.lists.push([bridge()])
    await expect(flashEsp32(r.config, bridge() as Esp32Board)).rejects.toBe(refusal)
    const s = rig("ESP32-C3", "1.29.0", {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      connect: async () => Promise.reject("timeout")
    })
    s.lists.push([bridge()])
    await expect(flashEsp32(s.config, bridge() as Esp32Board)).rejects.toThrow(
      "nothing was written: timeout"
    )
    expect([...r.roms, ...s.roms]).toEqual(["close", "close"])
  })

  it("restarts the board untouched when the download fails", async () => {
    const r = rig()
    r.config.firmware = {
      cache_dir: join(tmpdir(), `qualithm-esp32-${randomUUID()}`),
      fetch: async () => Promise.reject(new Error("offline"))
    }
    r.lists.push([bridge()])
    await expect(flashEsp32(r.config, bridge() as Esp32Board)).rejects.toThrow("offline")
    expect(r.roms).toEqual(["connect", "restart", "close"])
  })

  it("fails when the board comes back running another release", async () => {
    const r = rig("ESP32-C3", "1.28.0")
    r.lists.push([bridge()])
    await expect(flashEsp32(r.config, bridge() as Esp32Board)).rejects.toThrow(
      "the board runs MicroPython 1.28.0 after flashing, not 1.29.0"
    )
  })

  it("fails when the board never comes back", async () => {
    const r = rig()
    const s3: Board = { state: "micropython", port: "/dev/x", serialNumber: "aa", family: "esp32" }
    r.lists.push([s3], [])
    await expect(flashEsp32(r.config, s3 as Esp32Board)).rejects.toThrow(
      "the board didn't restart into its bootloader in time"
    )
    const late = rig()
    late.lists.push([])
    await expect(flashEsp32(late.config, bridge() as Esp32Board)).rejects.toThrow(
      "the board didn't restart running MicroPython in time"
    )
  })

  it("retries opening a port that has only just appeared, then gives up", async () => {
    const r = rig()
    r.lists.push([bridge()])
    const { open } = r.config
    let refusals = 1
    r.config.open = async (path) => {
      if (refusals > 0) {
        refusals--
        return Promise.reject(new CliError("serial port is in use", "unavailable"))
      }
      return open(path)
    }
    await expect(flashEsp32(r.config, bridge() as Esp32Board)).resolves.toMatchObject({
      version: "1.29.0"
    })
    r.config.open = async () => Promise.reject(new CliError("serial port is in use", "unavailable"))
    await expect(flashEsp32(r.config, bridge() as Esp32Board)).rejects.toThrow("in use")
  })
})

const nano: Board = {
  state: "esp32",
  port: "/dev/cu.usbmodem48CA432F08A82",
  serialNumber: "48CA432F08A8",
  vendorId: "2341",
  productId: "0070"
}
const nanoRom: Board = {
  state: "esp32",
  port: "/dev/cu.usbmodem1201",
  serialNumber: "48:CA:43:2F:08:A8",
  vendorId: "303a",
  productId: "1001"
}

// qualithm/pm#8431: a wiped chip on its own USB can restart before its ROM answers.
describe("reaching the ROM of a chip that keeps restarting", () => {
  /** A ROM that is gone the first `times` times it is asked, and never after a write. */
  const flaky = (times: number): { rom: Partial<RomLoader>; tries: () => number } => {
    let tries = 0
    return {
      tries: () => tries,
      rom: {
        connect: async () => {
          tries += 1
          return tries <= times
            ? Promise.reject(new PortClosedError("/dev/cu.usbmodem1201"))
            : Promise.resolve("ESP32-C3")
        }
      }
    }
  }
  const own = nanoRom

  it("tries again until the ROM answers, then writes once", async () => {
    const { rom, tries } = flaky(2)
    const r = rig("ESP32-C3", "1.29.0", rom)
    r.lists.push([own])
    await expect(flashEsp32(r.config, own)).resolves.toMatchObject({ version: "1.29.0" })
    expect(tries()).toBe(3)
    expect(r.roms.filter((call) => call.startsWith("write"))).toHaveLength(1)
  })

  it("finds the same chip again by its serial number when its port changed", async () => {
    const { rom } = flaky(1)
    const r = rig("ESP32-C3", "1.29.0", rom)
    const opened: string[] = []
    const { open } = r.config
    r.config.open = async (path) => {
      opened.push(path)
      return open(path)
    }
    const other = { ...own, serialNumber: "AA:BB:CC:DD:EE:FF" }
    r.lists.push([other], [other, { ...own, port: "/dev/cu.usbmodem1301" }])
    await expect(flashEsp32(r.config, own)).resolves.toMatchObject({ version: "1.29.0" })
    expect(opened.slice(0, 2)).toEqual([own.port, "/dev/cu.usbmodem1301"])
  })

  it("gives up after a few tries, and never retries behind a bridge", async () => {
    const own4 = flaky(Infinity)
    const r = rig("ESP32-C3", "1.29.0", own4.rom)
    r.lists.push([own])
    await expect(flashEsp32(r.config, own)).rejects.toThrow(PortClosedError)
    expect(own4.tries()).toBe(4)
    const bridged = flaky(Infinity)
    const s = rig("ESP32-C3", "1.29.0", bridged.rom)
    await expect(flashEsp32(s.config, { ...own, vendorId: "10c4" })).rejects.toThrow(
      PortClosedError
    )
    expect(bridged.tries()).toBe(1)
  })

  it("erases nothing when another chip answers on the port", async () => {
    const r = rig("ESP32-C3", "1.29.0", { id: async () => Promise.resolve("aabbccddeeff") })
    r.lists.push([own])
    for (const flash of [flashEsp32(r.config, own), flashEsp32Image(r.config, own, whole(5))]) {
      await expect(flash).rejects.toThrow("another board answered on this port")
    }
    expect(r.roms.filter((call) => call.startsWith("write"))).toEqual([])
    expect(r.roms).toContain("restart")
  })

  it("never writes a second time when the write itself fails", async () => {
    let writes = 0
    const r = rig("ESP32-C3", "1.29.0", {
      write: async () => {
        writes += 1
        return Promise.reject(new PortClosedError("/dev/cu.usbmodem1201"))
      }
    })
    await expect(flashEsp32(r.config, own)).rejects.toThrow(PortClosedError)
    expect(writes).toBe(1)
  })
})

// qualithm/pm#7869: a board that answers slowly once looked blank, and was erased.
describe("the check before an ESP32 is erased", () => {
  const entry = (label: string, offset: number, size: number): Buffer => {
    const bytes = Buffer.alloc(32)
    bytes.set([0xaa, 0x50, 1, 0x81])
    bytes.writeUInt32LE(offset, 4)
    bytes.writeUInt32LE(size, 8)
    bytes.write(label, 12, "latin1")
    return bytes
  }
  /** A flash with `entries` as its partition table and `heads` at their addresses, else erased. */
  const flash = (entries: Buffer[], heads: Record<number, Buffer> = {}): Partial<RomLoader> => ({
    read: async (address, size) => {
      if (address + size > 0x400000) {
        throw new Error("read past the end of the flash")
      }
      const bytes = Buffer.alloc(size, 0xff)
      Buffer.concat(address === 0x8000 ? entries : [heads[address] ?? Buffer.alloc(0)]).copy(bytes)
      return Promise.resolve(bytes)
    }
  })
  // As read off an ESP32-C3 running MicroPython 1.29.0, which lists no partition for its files.
  const app = [entry("nvs", 0x9000, 0x6000), entry("factory", 0x10000, 0x1f0000)]
  const littlefs = Buffer.from("01000000f00ffff76c6974746c656673", "hex")
  const fat = Buffer.alloc(512)
  fat.set([0x55, 0xaa], 510)
  const listed = [...app, entry("vfs", 0x200000, 0x200000)]
  const files = flash(app, { 0x200000: littlefs })

  const look = async (held: Partial<RomLoader>): Promise<boolean> => {
    const r = rig("ESP32-C3", "1.29.0", held)
    r.lists.push([bridge()])
    let holds = false
    await flashEsp32(r.config, bridge() as Esp32Board, async (target) => {
      holds = await target.holdsFiles()
    })
    return holds
  }

  it("finds MicroPython's files, listed as a partition or not", async () => {
    for (const held of [
      files,
      flash(listed, { 0x200000: littlefs }),
      flash(listed, { 0x200000: fat }),
      { ...files, size: async () => Promise.resolve(undefined) }
    ]) {
      expect(await look(held)).toBe(true)
    }
  })

  it("finds none on a blank chip, under other firmware, or before they are formatted", async () => {
    const full = Array.from({ length: 96 }, () => entry("app", 0x10000, 0x10000))
    for (const held of [
      flash([]),
      // An Arduino sketch's partitions fill the flash, so nothing follows them.
      flash([entry("spiffs", 0x290000, 0x170000)], { 0x290000: Buffer.from("spiffs") }),
      flash(full),
      flash(app),
      flash(listed)
    ]) {
      expect(await look(held)).toBe(false)
    }
  })

  it("asks once the image is ready, with the chip's ID, and restarts a board it may not erase", async () => {
    const asked: string[] = []
    const refuse = async ({ id }: { id: string }): Promise<void> => {
      asked.push(id)
      return Promise.reject(new CliError("keep it", "unavailable"))
    }
    const r = rig()
    r.lists.push([bridge()])
    await expect(flashEsp32(r.config, bridge() as Esp32Board, refuse)).rejects.toThrow("keep it")
    await expect(
      flashEsp32Image(r.config, bridge() as Esp32Board, whole(5), refuse)
    ).rejects.toThrow("keep it")
    expect(r.roms).toEqual(["connect", "restart", "close", "connect", "restart", "close"])
    r.config.firmware.fetch = async () => Promise.reject(new Error("offline"))
    r.config.firmware.cache_dir = join(tmpdir(), `qualithm-esp32-${randomUUID()}`)
    await expect(flashEsp32(r.config, bridge() as Esp32Board, refuse)).rejects.toThrow()
    expect(asked).toEqual(["48ca432f08a8", "48ca432f08a8"])
  })

  it("tells an image flash which chip it erases, and whether it holds files", async () => {
    const r = rig("ESP32-C3", "1.29.0", files)
    r.lists.push([bridge()])
    let holds = false
    await flashEsp32Image(r.config, bridge() as Esp32Board, whole(5), async (target) => {
      holds = await target.holdsFiles()
    })
    expect(holds).toBe(true)
  })
})

describe("restartEsp32Sketch", () => {
  it("touches a sketch's port, restarts the ROM and finds the sketch again", async () => {
    const r = rig("ESP32-S3")
    r.lists.push([nanoRom], [nanoRom], [nano])
    expect(await restartEsp32Sketch(r.config, nano as Esp32Board)).toEqual({
      port: "/dev/cu.usbmodem48CA432F08A82",
      serialNumber: "48CA432F08A8"
    })
    expect(r.boards[0]?.controls).toEqual([{ dtr: true }, 1200, { dtr: false }])
    expect(r.roms).toEqual(["connect", "restart", "close"])
  })

  it("refuses a board that isn't on a sketch's port", async () => {
    const r = rig("ESP32-S3")
    await expect(restartEsp32Sketch(r.config, nanoRom as Esp32Board)).rejects.toThrow(
      "the board isn't running an Arduino sketch"
    )
  })
})

describe("flashEsp32Image", () => {
  it("touches an Arduino sketch's port at 1200 baud, writes the image and finds the sketch again", async () => {
    const r = rig("ESP32-S3")
    const sketch = whole(9)
    r.lists.push([nano], [nanoRom], [nanoRom], [nano])
    const result = await flashEsp32Image(r.config, nano, sketch)
    expect(result).toEqual({
      port: "/dev/cu.usbmodem48CA432F08A82",
      serialNumber: "48CA432F08A8",
      chip: "ESP32-S3",
      bytes: sketch.length
    })
    expect(r.boards[0]?.controls).toEqual([{ dtr: true }, 1200, { dtr: false }])
    expect(r.roms).toEqual(["connect", `write ${String(sketch.length)}`, "restart", "close"])
    expect(r.infos).toEqual([{ usbVendorId: 0x303a, usbProductId: 0x1001 }])
  })

  it("counts a sketch that leaves USB during the touch as restarted, but not other failures", async () => {
    const r = rig("ESP32-S3")
    const { open } = r.config
    r.config.open = async (path) => {
      const port = await open(path)
      port.setSignals = async (signals) =>
        signals.dtr === false ? Promise.reject(new PortClosedError(path)) : Promise.resolve()
      return port
    }
    r.lists.push([nano], [nanoRom], [nanoRom], [nano])
    await expect(flashEsp32Image(r.config, nano as Esp32Board, whole(9))).resolves.toMatchObject({
      chip: "ESP32-S3"
    })
    const broken = rig("ESP32-S3")
    broken.config.open = async (path) => {
      const port = await open(path)
      port.setBaudRate = async () => Promise.reject(new CliError("set 1200 baud", "error"))
      return port
    }
    broken.lists.push([nano])
    await expect(flashEsp32Image(broken.config, nano as Esp32Board, whole(9))).rejects.toThrow(
      "set 1200 baud"
    )
  })

  it("writes to a board already in reach of its ROM and returns it as it comes back", async () => {
    const r = rig("ESP32-C3")
    r.lists.push([bridge()])
    await expect(flashEsp32Image(r.config, bridge() as Esp32Board, whole(5))).resolves.toEqual({
      port: "/dev/cu.usbserial-1",
      serialNumber: "54FC019337",
      chip: "ESP32-C3",
      bytes: whole(5).length
    })
    expect(r.boards[0]?.controls).toEqual([])
  })

  it("refuses an image for another chip, or a chip it doesn't support, and restarts the board", async () => {
    const r = rig("ESP32-C3")
    r.lists.push([bridge()])
    await expect(flashEsp32Image(r.config, bridge() as Esp32Board, whole(9))).rejects.toThrow(
      "the firmware is for another chip: its header names chip 9"
    )
    expect(r.roms).toEqual(["connect", "restart", "close"])
    const h2 = rig("ESP32-H2")
    h2.lists.push([bridge()])
    await expect(
      flashEsp32Image(h2.config, bridge() as Esp32Board, whole(5))
    ).rejects.toMatchObject({
      code: "usage",
      message: "the board is an ESP32-H2: plug in an ESP32-S3, ESP32-C3 or ESP32-C6"
    })
  })

  it("refuses an app image without the bootloader and partition table before touching the board", async () => {
    const r = rig("ESP32-S3")
    r.lists.push([nano])
    await expect(flashEsp32Image(r.config, nano as Esp32Board, image(9))).rejects.toMatchObject({
      code: "usage",
      message:
        "the image has no partition table at 0x8000: pass the merged binary, which holds the whole flash"
    })
    expect(r.boards).toEqual([])
    expect(r.roms).toEqual([])
  })

  it("returns a board the ROM reached directly as soon as it's listed again", async () => {
    const r = rig("ESP32-S3")
    r.lists.push([nanoRom])
    await expect(flashEsp32Image(r.config, nanoRom as Esp32Board, whole(9))).resolves.toMatchObject(
      {
        port: "/dev/cu.usbmodem1201"
      }
    )
  })

  it("leaves a board whose write failed in its ROM", async () => {
    const r = rig("ESP32-C3", "1.29.0", {
      write: async () => Promise.reject(new CliError("write failed", "error"))
    })
    r.lists.push([bridge()])
    await expect(flashEsp32Image(r.config, bridge() as Esp32Board, whole(5))).rejects.toThrow(
      "write failed"
    )
    expect(r.roms).toEqual(["connect", "close"])
  })

  it("fails when the sketch never leaves the bootloader", async () => {
    const r = rig("ESP32-S3")
    r.lists.push([nano], [nanoRom])
    await expect(flashEsp32Image(r.config, nano as Esp32Board, whole(9))).rejects.toThrow(
      "the board didn't come back after flashing in time"
    )
  })
})

describe("esptoolRom", () => {
  it("reads the chip's ID as MicroPython spells it, and its flash", async () => {
    const rom = esptoolRom(new FakeBoard(), {})
    await expect(rom.id()).resolves.toBe("441bf6f5521c")
    await expect(rom.read(1, 2)).resolves.toEqual(new Uint8Array([1, 2]))
    await expect(rom.size()).resolves.toBeUndefined()
    loader.size = "4MB"
    await expect(rom.size()).resolves.toBe(0x400000)
  })

  it("connects, writes the whole flash verified, clears the S3's download latch and restarts", async () => {
    loader.calls.length = 0
    loader.chip = "ESP32-S3"
    const rom = esptoolRom(new FakeBoard(), { usbVendorId: 0x303a })
    expect(await rom.connect()).toBe("ESP32-S3")
    await rom.write(new Uint8Array([1, 2]))
    await rom.restart()
    await rom.close()
    expect(loader.calls).toEqual([
      "main",
      "write 0 true 55a54008ad1ba589aa210d2629c1df41",
      "reg 0x6000812c 0 1",
      "after custom_reset D0|R1|W100|R0",
      "disconnect"
    ])
  })

  it("restarts other chips without touching registers", async () => {
    loader.calls.length = 0
    loader.chip = "ESP32-C3"
    await esptoolRom(new FakeBoard(), {}).restart()
    expect(loader.calls).toEqual(["after custom_reset D0|R1|W100|R0"])
  })
})

describe("defaultEsp32FlashConfig", () => {
  it("uses the pinned builds, esptool-js and the given list and opener", async () => {
    const list = async (): Promise<Board[]> => Promise.resolve([])
    const open = async (): Promise<ControlSerialPort> => Promise.resolve(new FakeBoard())
    const config = defaultEsp32FlashConfig(list, open)
    expect(config.list).toBe(list)
    expect(config.open).toBe(open)
    expect(config.rom).toBe(esptoolRom)
    expect(config.builds).toBe(MICROPYTHON_ESP32)
    expect(config.appear_timeout_ms).toBe(30000)
    await expect(config.sleep(0)).resolves.toBeUndefined()
  })
})

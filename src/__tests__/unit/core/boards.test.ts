import { createHash } from "node:crypto"

import { describe, expect, it } from "vitest"

import type { BeforeErase } from "../../../board/esp32.ts"
import { HEAP_MARKER, heapFloor, heapProbe } from "../../../board/heap.ts"
import { CHIP_ID, PYTHON_NAME, READ_KEPT, restoreCode } from "../../../board/keep.ts"
import type { Board } from "../../../board/pico.ts"
import { defaultRawReplConfig } from "../../../board/raw-repl.ts"
import { DEVICE_SDK } from "../../../board/sdk.ts"
import { PortClosedError } from "../../../board/serial.ts"
import { PROBE } from "../../../board/sync.ts"
import { boardOps, type DeployResult, pickRunning } from "../../../core/boards.ts"
import { CliError } from "../../../envelope.ts"
import { FakeBoard, type Reply } from "../board/fake-board.ts"

const running = (serialNumber?: string, port = "/dev/cu.a"): Board => ({
  state: "micropython",
  port,
  ...(serialNumber === undefined ? {} : { serialNumber })
})
const waiting: Board = { state: "bootsel", drive: "/Volumes/RP2350" }

describe("pickRunning", () => {
  it("picks the only running board", () => {
    expect(pickRunning([waiting, running("a")])).toEqual(running("a"))
  })

  it("picks a board by serial number, ignoring case", () => {
    expect(pickRunning([running("a"), running("b", "/dev/cu.b")], "B")).toEqual(
      running("b", "/dev/cu.b")
    )
  })

  it("refuses an unknown serial number", () => {
    expect(() => pickRunning([running("a")], "z")).toThrow("no running board with serial number z")
  })

  it("asks for a serial number when several boards run", () => {
    expect(() => pickRunning([running("a"), running("b")])).toThrow(
      "2 boards are running: name one by its serial number"
    )
  })

  it("says to flash a board that waits in BOOTSEL", () => {
    expect(() => pickRunning([waiting])).toThrow(
      "the board is in BOOTSEL and runs nothing yet: flash it first"
    )
  })

  it("says to plug a board in when there is none", () => {
    expect(() => pickRunning([])).toThrow(
      "no board found: plug in an ESP32, or a Pico 2 W running MicroPython"
    )
  })
})

describe("boardOps", () => {
  const fast = { ...defaultRawReplConfig, enter_timeout_ms: 5000, exec_timeout_ms: 5000 }

  const timing = {
    appear_timeout_ms: 1000,
    poll_ms: 1,
    sleep: async () => Promise.resolve(),
    read_wait_ms: 1,
    boot_quiet_ms: 5,
    boot_timeout_ms: 1000,
    max_chunks: 10
  }

  /** Lists `lists` in turn, repeating the last; the board is plugged in by default. */
  const ops = (
    board: FakeBoard,
    lists: Board[][] = [[running("abc", "/dev/cu.pico")]],
    extra: Partial<Parameters<typeof boardOps>[0]> = {}
  ): ReturnType<typeof boardOps> => {
    let call = 0
    return boardOps({
      list: async () => Promise.resolve(lists[Math.min(call++, lists.length - 1)] ?? []),
      open: async () => Promise.resolve(board),
      flash: async () => Promise.reject(new Error("not used")),
      flashImage: async () => Promise.reject(new Error("not used")),
      repl: fast,
      ...timing,
      ...extra
    })
  }
  const pico = running("abc", "/dev/cu.pico")

  it("runs code on the board and closes its port", async () => {
    const board = new FakeBoard({ "print(42)": { stdout: "42\r\n" } })
    expect(await ops(board).run(undefined, "print(42)")).toEqual({
      board: { port: "/dev/cu.pico", serialNumber: "abc" },
      output: "42\r\n"
    })
    expect(board.closed).toBe(true)
    // A Pico's own USB doesn't wire the modem lines to anything, so they are left alone.
    expect(board.controls).toEqual([])
  })

  it("closes the port when the code raises", async () => {
    const board = new FakeBoard({ boom: { stderr: "ValueError: no\r\n" } })
    await expect(ops(board).run(undefined, "boom")).rejects.toThrow(
      "the board raised ValueError: no"
    )
    expect(board.closed).toBe(true)
  })

  it("resets the board and waits until it is back", async () => {
    const board = new FakeBoard()
    board.vanishes = true
    const back = running("ABC", "/dev/cu.new")
    const reset = ops(board, [[pico], [pico], [], [waiting], [back]])
    expect(await reset.reset("abc")).toEqual({ port: "/dev/cu.new", serialNumber: "ABC" })
    expect(board.ran).toContain("import machine\nmachine.reset()")
  })

  const esp32: Board = {
    state: "esp32",
    port: "/dev/cu.usbserial-1",
    serialNumber: "54FC019337",
    vendorId: "1a86",
    productId: "55d4"
  }
  const reset = "import machine\nmachine.reset()"

  it("releases a bridge's RTS before its DTR, so opening the port leaves the chip running", async () => {
    const board = new FakeBoard({ "print(42)": { stdout: "42\r\n" } })
    await ops(board, [[esp32]]).run(undefined, "print(42)")
    expect(board.controls).toEqual([{ rts: false }, { dtr: false }])
  })

  it("raises an Arduino sketch's DTR, which its serial output waits for", async () => {
    const board = new FakeBoard({ "print(42)": { stdout: "42\r\n" } })
    const nano: Board = { ...esp32, vendorId: "2341", productId: "0070" }
    await ops(board, [[nano]]).run(undefined, "print(42)")
    expect(board.controls).toEqual([{ dtr: true, rts: false }])
  })

  it("releases an ESP32's USB JTAG lines together when it opens its port", async () => {
    const board = new FakeBoard({ "print(42)": { stdout: "42\r\n" } })
    const jtag: Board = { ...esp32, vendorId: "303a", productId: "1001" }
    await ops(board, [[jtag]]).run(undefined, "print(42)")
    expect(board.controls).toEqual([{ dtr: false, rts: false }])
  })

  it("resets an ESP32 and reads its boot before closing the port", async () => {
    const board = new FakeBoard({
      [reset]: { stdout: "ESP-ROM:esp32c6-20220919\r\nrig: booted\r\n" }
    })
    let readsAfterReset = 0
    const read = board.read.bind(board)
    board.read = async () => {
      if (board.ran.includes(reset)) {
        readsAfterReset++
      }
      return read()
    }
    const o = ops(board, [[esp32]], { appear_timeout_ms: 60000 })
    expect(await o.reset()).toEqual({ port: "/dev/cu.usbserial-1", serialNumber: "54FC019337" })
    expect(board.ran).toContain(reset)
    expect(readsAfterReset).toBeGreaterThan(1)
    expect(board.closed).toBe(true)
  })

  it("restarts an Arduino sketch through its ROM, never its REPL", async () => {
    const sketch: Board = {
      state: "esp32",
      port: "/dev/cu.usbmodem48CA432F08A82",
      serialNumber: "48CA432F08A8",
      vendorId: "2341",
      productId: "0070"
    }
    const asked: (string | undefined)[] = []
    const board = new FakeBoard()
    const o = ops(board, [[sketch]], {
      restartSketch: async (serialNumber) => {
        asked.push(serialNumber)
        return Promise.resolve({
          port: "/dev/cu.usbmodem48CA432F08A82",
          serialNumber: "48CA432F08A8"
        })
      }
    })
    expect(await o.reset()).toEqual({
      port: "/dev/cu.usbmodem48CA432F08A82",
      serialNumber: "48CA432F08A8"
    })
    expect(asked).toEqual(["48CA432F08A8"])
    expect(board.ran).toEqual([])
    await expect(ops(board, [[sketch]]).reset()).rejects.toThrow(
      "restarting an Arduino sketch isn't set up here"
    )
  })

  it("stops waiting for an ESP32's boot when it stays silent or its port goes", async () => {
    const silent = new FakeBoard({ [reset]: "silent" })
    expect(await ops(silent, [[esp32]], { boot_timeout_ms: 20 }).reset()).toEqual({
      port: "/dev/cu.usbserial-1",
      serialNumber: "54FC019337"
    })
    const gone = new FakeBoard()
    gone.vanishes = true
    expect(await ops(gone, [[esp32]]).reset()).toEqual({
      port: "/dev/cu.usbserial-1",
      serialNumber: "54FC019337"
    })
  })

  it("fails a reset when an ESP32's port fails while it boots", async () => {
    const board = new FakeBoard({ [reset]: { stdout: "ESP-ROM:esp32c6-20220919\r\n" } })
    const read = board.read.bind(board)
    let accepted = false
    board.read = async () => {
      if (accepted) {
        throw new Error("EIO")
      }
      const bytes = await read()
      accepted = board.ran.includes(reset) && Buffer.from(bytes).toString().includes("K")
      return bytes
    }
    await expect(ops(board, [[esp32]]).reset()).rejects.toThrow("EIO")
  })

  it("tracks a board without a serial number by its port", async () => {
    const board = new FakeBoard()
    board.vanishes = true
    const anonymous = running(undefined, "/dev/cu.x")
    const other = running("zzz", "/dev/cu.y")
    expect(await ops(board, [[anonymous], [other], [anonymous]]).reset()).toEqual({
      port: "/dev/cu.x"
    })
  })

  it("fails when the board never leaves USB after a reset", async () => {
    const board = new FakeBoard()
    board.vanishes = true
    await expect(ops(board, [[pico]], { appear_timeout_ms: 5 }).reset()).rejects.toEqual(
      new CliError("the board didn't restart: it never left USB", "unavailable")
    )
  })

  // qualithm/pm#8431: a wiped ESP32 on its own USB restarts every few seconds, and is off USB for a
  // moment each time.
  describe("a board that is off USB for a moment", () => {
    const blank: Board = {
      state: "esp32",
      port: "/dev/cu.usbmodem14101",
      serialNumber: "44:1B:F6:F5:52:1C",
      vendorId: "303a",
      productId: "1001"
    }
    const noPort = (): CliError =>
      new CliError("no serial port at /dev/cu.usbmodem14101", "not_found")
    /** Fails `open` with `error` the first `times` times. */
    const gap = (
      board: FakeBoard,
      times: number,
      error: () => Error
    ): { tries: () => number; open: () => Promise<FakeBoard> } => {
      let opens = 0
      return {
        tries: () => opens,
        open: async (): Promise<FakeBoard> => {
          opens += 1
          return opens <= times ? Promise.reject(error()) : Promise.resolve(board)
        }
      }
    }

    it("flashes it when its port is missing the first two times", async () => {
      const { open, tries } = gap(new FakeBoard({ [PYTHON_NAME]: { stdout: "" } }), 2, noPort)
      const flashed = { port: blank.port, version: "1.29.0", machine: "ESP32S3" }
      const flash = async (): Promise<typeof flashed> => Promise.resolve(flashed)
      await expect(
        ops(new FakeBoard(), [[blank]], { open, flash }).flash("441bf6f5521c0000")
      ).resolves.toMatchObject(flashed)
      expect(tries()).toBe(3)
    })

    it("opens the named board when another has taken its port", async () => {
      const right = new FakeBoard({ "print(1)": { stdout: "1" } })
      const wrong = new FakeBoard({ "print(1)": { stdout: "2" } })
      let opens = 0
      const open = async (path: string): Promise<FakeBoard> => {
        opens += 1
        if (opens === 1) {
          throw noPort()
        }
        return Promise.resolve(path === "/dev/cu.b" ? right : wrong)
      }
      const moved = [running("other", "/dev/cu.a"), running("abc", "/dev/cu.b")]
      const lists = [[running("abc", "/dev/cu.a")], [running("other", "/dev/cu.a")], moved]
      await expect(ops(right, lists, { open }).run("abc", "print(1)")).resolves.toMatchObject({
        output: "1"
      })
      expect(wrong.ran).toEqual([])
    })

    it("tells the flash which board it chose when none was named", async () => {
      const named: (string | undefined)[] = []
      const flash = async (serial?: string): Promise<never> => {
        named.push(serial)
        return Promise.reject(new CliError("stop", "error"))
      }
      const board = new FakeBoard({ [PYTHON_NAME]: { stdout: "" } })
      await expect(ops(board, [[blank]], { flash }).flash()).rejects.toThrow("stop")
      expect(named).toEqual(["44:1B:F6:F5:52:1C"])
    })

    it("keeps to the board it chose when none was named, though another is listed later", async () => {
      const right = new FakeBoard({ "import os\nprint(os.uname().release)": { stdout: "1.29.0" } })
      const wrong = new FakeBoard()
      const chosen = { ...blank, serialNumber: "aa01aa01" }
      const other = { ...blank, port: "/dev/cu.other", serialNumber: "bb02bb02" }
      const open = async (path: string): Promise<FakeBoard> =>
        Promise.resolve(path === other.port ? wrong : right)
      const images: (string | undefined)[] = []
      const flashImage = async (serial: string | undefined): Promise<never> => {
        images.push(serial)
        return Promise.reject(new CliError("stop", "error"))
      }
      const o = ops(right, [[chosen], [chosen], [other]], { open, flashImage })
      await expect(o.probe(undefined)).rejects.toThrow(
        "no running board with serial number aa01aa01"
      )
      expect(wrong.ran).toEqual([])
      const p = ops(right, [[chosen]], { open, flashImage })
      await expect(p.flashImage(undefined, "/s.bin")).rejects.toThrow("stop")
      expect(images).toEqual(["aa01aa01"])
    })

    it("closes a port that drops as its lines are set, and opens it again", async () => {
      const dropped = new FakeBoard()
      dropped.setSignals = async () => Promise.reject(new PortClosedError(blank.port))
      const back = new FakeBoard({ "print(1)": { stdout: "1" } })
      let opens = 0
      const open = async (): Promise<FakeBoard> => Promise.resolve(opens++ === 0 ? dropped : back)
      await expect(
        ops(back, [[blank]], { open }).run(undefined, "print(1)")
      ).resolves.toMatchObject({ output: "1" })
      expect(dropped.closed).toBe(true)
    })

    it("waits for it to be listed again", async () => {
      const board = new FakeBoard({ "print(1)": { stdout: "1" } })
      const listed = running("abc", "/dev/cu.pico")
      await expect(ops(board, [[], [], [listed]]).run("abc", "print(1)")).resolves.toMatchObject({
        output: "1"
      })
    })

    it("still says that a board isn't plugged in, once the wait is over", async () => {
      await expect(ops(new FakeBoard(), [[]]).run("abc", "print(1)")).rejects.toEqual(
        new CliError("no running board with serial number abc", "not_found")
      )
      const { open } = gap(new FakeBoard(), Infinity, noPort)
      await expect(ops(new FakeBoard(), [[blank]], { open }).run(undefined, "x")).rejects.toEqual(
        noPort()
      )
    })

    it("fails at once on a port another program holds", async () => {
      const held = new CliError("the port is in use", "unavailable")
      const { open, tries } = gap(new FakeBoard(), 1, () => held)
      await expect(ops(new FakeBoard(), [[blank]], { open }).run(undefined, "x")).rejects.toBe(held)
      expect(tries()).toBe(1)
    })
  })

  /** Opens `first` for the reset, then `after` for every later open. */
  const reopened = (first: FakeBoard, after: FakeBoard): { open: () => Promise<FakeBoard> } => {
    let opens = 0
    return { open: async () => Promise.resolve(opens++ === 0 ? first : after) }
  }
  const uptime = "import time\nprint(time.ticks_ms())"

  it("reports a board back running when it restarted between two lists", async () => {
    const board = new FakeBoard()
    board.vanishes = true
    const back = new FakeBoard({ [uptime]: { stdout: "3\r\n" } })
    expect(
      await ops(board, [[pico]], { appear_timeout_ms: 20, ...reopened(board, back) }).reset()
    ).toEqual({ port: "/dev/cu.pico", serialNumber: "abc" })
    expect(back.ran).toEqual([uptime])
    expect(back.closed).toBe(true)
  })

  it("still fails when a board seen throughout has run since before the reset", async () => {
    const board = new FakeBoard()
    board.vanishes = true
    const same = new FakeBoard({ [uptime]: { stdout: "86400000\r\n" } })
    await expect(
      ops(board, [[pico]], { appear_timeout_ms: 5, ...reopened(board, same) }).reset()
    ).rejects.toEqual(new CliError("the board didn't restart: it never left USB", "unavailable"))
  })

  it("lets an unexpected error from the uptime check through", async () => {
    const board = new FakeBoard()
    board.vanishes = true
    const broken = new FakeBoard()
    broken.read = async () => Promise.reject(new Error("EIO"))
    await expect(
      ops(board, [[pico]], { appear_timeout_ms: 5, ...reopened(board, broken) }).reset()
    ).rejects.toThrow("EIO")
  })

  it("fails when the board doesn't come back", async () => {
    const board = new FakeBoard()
    board.vanishes = true
    await expect(ops(board, [[pico], []], { appear_timeout_ms: 5 }).reset()).rejects.toEqual(
      new CliError("the board didn't come back running MicroPython in time", "unavailable")
    )
  })

  it("reads and types through a tap, and closes it", async () => {
    const board = new FakeBoard()
    const o = ops(board, undefined, {
      sleep: async (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    })
    expect(await o.write(undefined, "\r\x02")).toEqual({
      port: "/dev/cu.pico",
      serialNumber: "abc"
    })
    const page = await o.logs(undefined, 0, 1000, 10)
    expect(page.chunks.map((c) => c.text).join("")).toContain("MicroPython")
    await o.close()
    expect(board.closed).toBe(true)
  })

  it("lets go of a released board's port and refuses every verb on it until it's reconnected", async () => {
    const board = new FakeBoard({ "print(42)": { stdout: "42\r\n" } })
    const o = ops(board, undefined, {
      flash: async () =>
        Promise.resolve({ port: "/dev/cu.pico", version: "1.29.0", machine: "Pico" }),
      flashImage: async (_serial, path) =>
        Promise.resolve({ port: "/dev/cu.pico", chip: "ESP32-S3", bytes: path.length })
    })
    await o.logs(undefined, 0, 0, 10)
    expect(await o.release("abc")).toEqual({ serialNumber: "abc" })
    expect(board.closed).toBe(true)
    const refusal = new CliError("board abc is released: reconnect it first", "conflict")
    await expect(o.flash(undefined)).rejects.toEqual(refusal)
    await expect(o.flashImage(undefined, "/s.bin")).rejects.toEqual(refusal)
    await expect(o.reset("abc")).rejects.toEqual(refusal)
    await expect(o.run(undefined, "print(42)")).rejects.toEqual(refusal)
    await expect(o.probe(undefined)).rejects.toEqual(refusal)
    await expect(o.deploy(undefined, [], DEVICE_SDK.version, false)).rejects.toEqual(refusal)
    await expect(o.logs(undefined, 0, 0, 10)).rejects.toEqual(refusal)
    await expect(o.write(undefined, "x")).rejects.toEqual(refusal)
    expect(await o.reconnect("ABC")).toEqual({ serialNumber: "ABC" })
    expect((await o.run(undefined, "print(42)")).output).toBe("42\r\n")
    expect(await o.flash(undefined)).toMatchObject({ version: "1.29.0" })
    expect(await o.flashImage(undefined, "/s.bin")).toMatchObject({ chip: "ESP32-S3", bytes: 6 })
  })

  it("releases a board again while it's off USB, but never one it can't find", async () => {
    const o = ops(new FakeBoard(), [[pico], []])
    await o.release("abc")
    expect(await o.release("abc")).toEqual({ serialNumber: "abc" })
    await expect(o.release("def0")).rejects.toEqual(
      new CliError("no board with serial number def0 is plugged in", "not_found")
    )
  })

  it("deploys to a running board and reports the sync", async () => {
    const board = new FakeBoard()
    const result = await ops(board).deploy(
      undefined,
      [{ path: "/main.py", bytes: new Uint8Array([0x31]) }],
      DEVICE_SDK.version,
      false
    )
    expect(result).toEqual({
      board: { port: "/dev/cu.pico", serialNumber: "abc" },
      written: ["/main.py"],
      removed: [],
      unchanged: 0
    })
    expect(board.closed).toBe(true)
  })

  it("writes the device SDK files the deploy carries, beside the project", async () => {
    const board = new FakeBoard()
    const sdk = { path: "/lib/qualithm_device/pico.mpy", bytes: new Uint8Array([0x4d]) }
    const result = await ops(board, [[waiting]]).deploy(
      undefined,
      [{ path: "/main.py", bytes: new Uint8Array() }, sdk],
      DEVICE_SDK.version,
      true
    )
    expect(result.written).toEqual(["/main.py", "/lib/qualithm_device/pico.mpy"])
  })

  it("flashes a blank board before deploying to it", async () => {
    const board = new FakeBoard()
    const flashed: string[] = []
    const o = ops(board, [[waiting], [pico]], {
      flash: async (serial) => {
        flashed.push(serial ?? "-")
        return Promise.resolve({ port: "/dev/cu.pico", version: "1.29.0", machine: "Pico" })
      }
    })
    const result = await o.deploy(
      undefined,
      [{ path: "/main.py", bytes: new Uint8Array() }],
      DEVICE_SDK.version,
      false
    )
    expect(result).toMatchObject({ flashed: "1.29.0", written: ["/main.py"] })
    expect(flashed).toEqual(["-"])
  })

  it("deploys to the only blank board beside running ones, by the ID it comes back with", async () => {
    const board = new FakeBoard()
    const other = running("zzz", "/dev/cu.other")
    const back = running("a6afd22c8a7c3ef8", "/dev/cu.pico")
    const opened: string[] = []
    const o = ops(
      board,
      [
        [other, waiting],
        [other, back]
      ],
      {
        open: async (path) => {
          opened.push(path)
          return Promise.resolve(board)
        },
        flash: async () =>
          Promise.resolve({
            port: "/dev/cu.pico",
            serialNumber: "a6afd22c8a7c3ef8",
            version: "1.29.0",
            machine: "Pico"
          })
      }
    )
    const result = await o.deploy(
      undefined,
      [{ path: "/main.py", bytes: new Uint8Array() }],
      DEVICE_SDK.version,
      false
    )
    expect(result).toMatchObject({ board: { port: "/dev/cu.pico" }, flashed: "1.29.0" })
    expect(opened).toEqual(["/dev/cu.pico"])
  })

  it("says a blank board would be flashed on a dry run, touching nothing", async () => {
    const board = new FakeBoard()
    const result = await ops(board, [[waiting]]).deploy(
      undefined,
      [{ path: "/main.py", bytes: new Uint8Array() }],
      DEVICE_SDK.version,
      true
    )
    expect(result).toEqual({
      board: { port: "/Volumes/RP2350" },
      written: ["/main.py"],
      removed: [],
      unchanged: 0,
      flashed: "1.29.0"
    })
    expect(board.written).toEqual([])
  })

  const esp: Board = {
    state: "esp32",
    port: "/dev/cu.c3",
    serialNumber: "54FC019337",
    vendorId: "1a86",
    productId: "55d4"
  }
  const RELEASE = "import os\nprint(os.uname().release)"

  it("deploys to an ESP32 already running the release without flashing it", async () => {
    const board = new FakeBoard({ [RELEASE]: { stdout: "1.29.0\r\n" } })
    const result = await ops(board, [[esp]]).deploy(
      "54fc019337",
      [{ path: "/main.py", bytes: new Uint8Array() }],
      DEVICE_SDK.version,
      false
    )
    expect(result).toMatchObject({ board: { port: "/dev/cu.c3" }, written: ["/main.py"] })
    expect(result.flashed).toBeUndefined()
  })

  it("warns when an ESP32 program's imports leave too little memory for TLS", async () => {
    const main = "import big\n"
    const c3 = "micropython-firmware 0.3.0 with ESP32-C3"
    const floor = heapFloor(c3) ?? 0
    const deploy = async (inUse: number): Promise<DeployResult> => {
      const board = new FakeBoard({
        [RELEASE]: { stdout: "1.29.0\r\n" },
        [heapProbe("import big")]: { stdout: `${HEAP_MARKER}\r\n${String(inUse)}\r\n${c3}\r\n` }
      })
      return ops(board, [[esp]]).deploy(
        "54fc019337",
        [{ path: "/main.py", bytes: new TextEncoder().encode(main) }],
        DEVICE_SDK.version,
        false
      )
    }
    const over = await deploy(floor + 1024)
    expect(over.heap).toEqual({ in_use_bytes: floor + 1024, machine: c3 })
    expect(over.warnings).toEqual([
      expect.objectContaining({ code: "tls_memory_low", floor_bytes: floor })
    ])
    expect((await deploy(floor - 1024)).warnings).toBeUndefined()
  })

  it("never measures a Pico's heap", async () => {
    const board = new FakeBoard()
    const result = await ops(board).deploy(
      undefined,
      [{ path: "/main.py", bytes: new TextEncoder().encode("import time\n") }],
      DEVICE_SDK.version,
      false
    )
    expect(result.heap).toBeUndefined()
    expect(board.ran.some((code) => code.includes("mem_alloc"))).toBe(false)
  })

  it("flashes an ESP32 that runs another release or doesn't answer, then deploys", async () => {
    for (const reply of [{ stdout: "1.24.1\r\n" }, "silent" as const]) {
      const board = new FakeBoard({
        [RELEASE]: reply,
        [PYTHON_NAME]: { stdout: "micropython\r\n" },
        [READ_KEPT]: { stdout: "aa01\r\n-\r\n-\r\n" }
      })
      const flashed: string[] = []
      const o = ops(board, [[esp]], {
        repl: { ...fast, enter_timeout_ms: 50, exec_timeout_ms: 50 },
        flash: async (serial) => {
          flashed.push(serial ?? "-")
          board.answers = true
          return Promise.resolve({ port: "/dev/cu.c3", version: "1.29.0", machine: "C3" })
        }
      })
      if (reply === "silent") {
        board.answers = false
      }
      await expect(
        o.deploy(
          undefined,
          [{ path: "/main.py", bytes: new Uint8Array() }],
          DEVICE_SDK.version,
          false
        )
      ).resolves.toMatchObject({ flashed: "1.29.0" })
      expect(flashed).toEqual(["54FC019337"])
    }
  })

  // qualithm/pm#7869: a flash once wiped these, and the board had to be claimed as a new device.
  describe("what a flash keeps", () => {
    const line = (text: string): string => Buffer.from(text).toString("base64")
    const setup = line('{"wifi":{"ssid":"Home"}}')
    const credential = line('{"deviceId":"dvc_1","teamId":"tem_1"}')
    const flashed = { port: "/dev/cu.c3", version: "1.29.0", machine: "C3" }
    const sha = (base64: string): string =>
      createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex")
    const file = (base64: string): string => `${sha(base64)} ${base64}`
    /** What a chip answers: its ID, then each kept file or `-`. */
    const chip = (
      id: string,
      wifi = file(setup),
      token = file(credential)
    ): Record<string, Reply> => ({
      [PYTHON_NAME]: { stdout: "micropython\r\n" },
      [CHIP_ID]: { stdout: `${id}\r\n` },
      [READ_KEPT]: { stdout: `${id}\r\n${wifi}\r\n${token}\r\n` }
    })
    const restore = {
      setup: restoreCode({ path: "/qualithm-setup.json", base64: setup, sha256: sha(setup) }),
      credential: restoreCode({
        path: "/qualithm-credential.json",
        base64: credential,
        sha256: sha(credential)
      })
    }
    const restored = [CHIP_ID, restore.setup, restore.credential]
    const both = ["/qualithm-setup.json", "/qualithm-credential.json"]
    const quick = {
      repl: { ...fast, enter_timeout_ms: 50, exec_timeout_ms: 50, interrupt_retry_ms: 10 }
    }
    const silent = (): FakeBoard => {
      const board = new FakeBoard()
      board.answers = false
      return board
    }
    const s3: Board = { ...running("54FC019337", "/dev/cu.c3"), family: "esp32" } as Board
    const fails = async (work: Promise<unknown>): Promise<string> =>
      String(await work.catch((error: unknown) => error))

    type Bench = {
      o: ReturnType<typeof boardOps>
      /** Plugs in a board: what answers, the chip its ROM names, and whether it holds files. */
      plug: (port: FakeBoard, id: string, holds?: boolean, as?: Board) => void
      /** Makes the next flash fail, before the erase or after it. */
      failNext: (when: "before" | "after") => void
      /** Runs once the chip is erased, as the board comes back. */
      onErase: (then: () => void) => void
      erased: string[]
    }
    const bench = (first: FakeBoard, id = "aa01", board: Board = esp, holds = true): Bench => {
      let now = { port: first, id, holds, board }
      let fail: "before" | "after" | undefined
      let then = (): void => undefined
      const erased: string[] = []
      const erase = async (beforeErase?: BeforeErase): Promise<void> => {
        const failing = fail
        fail = undefined
        if (failing === "before") {
          throw new CliError("the download failed", "unavailable")
        }
        const { id: chipId, holds: files } = now
        await beforeErase?.({ id: chipId, holdsFiles: async () => Promise.resolve(files) })
        erased.push(chipId)
        then()
        if (failing === "after") {
          throw new CliError("the write failed", "unavailable")
        }
      }
      return {
        o: ops(first, [], {
          ...quick,
          list: async () => Promise.resolve([now.board]),
          open: async () => Promise.resolve(now.port),
          flash: async (_serial, beforeErase) => {
            await erase(beforeErase)
            return flashed
          },
          flashImage: async (_serial, _path, beforeErase) => {
            await erase(beforeErase)
            return { port: "/dev/cu.c3", chip: "ESP32-C3", bytes: 1 }
          }
        }),
        plug: (port, chipId, files = true, as = now.board) => {
          now = { port, id: chipId, holds: files, board: as }
        },
        failNext: (when) => {
          fail = when
        },
        onErase: (next) => {
          then = next
        },
        erased
      }
    }
    /** Leaves `aa01`'s files held: the write fails with the flash already erased. */
    const interrupted = async (board: Board = esp): Promise<Bench> => {
      const b = bench(new FakeBoard(chip("aa01")), "aa01", board)
      b.failNext("after")
      const failed = await fails(b.o.flash(undefined))
      expect(failed).toMatch(
        /^CliError: the write failed\. The board's Wi-Fi details and device cred/
      )
      expect(failed).toContain("run `qualithm board flash` again")
      expect(failed).not.toContain(credential)
      expect(failed).not.toContain(setup)
      return b
    }
    const empty = (id: string): FakeBoard => new FakeBoard(chip(id, "-", "-"))
    const none = { ...flashed, kept: [] }
    const main = [{ path: "/main.py", bytes: new Uint8Array() }]

    it("puts an ESP32's Wi-Fi details and credential back, read before it's erased", async () => {
      const before = new FakeBoard(chip("aa01"))
      const after = new FakeBoard(chip("aa01"))
      const b = bench(before)
      b.onErase(() => {
        expect(before.ran).toContain(READ_KEPT)
        b.plug(after, "aa01")
      })
      expect(await b.o.flash(undefined)).toEqual({ ...flashed, kept: both })
      expect(after.ran).toEqual(restored)
    })

    it("keeps them when a deploy flashes another release first, and probes them", async () => {
      const board = new FakeBoard({
        ...chip("aa01"),
        [RELEASE]: { stdout: "1.24.1\r\n" },
        [PROBE]: {
          stdout:
            '{"credential": true, "device": {"deviceId": "dvc_1", "teamId": "tem_1"}, "claimCode": false, "wifiNetwork": "Home"}\r\n'
        }
      })
      const { o } = bench(board)
      expect(await o.probe(undefined)).toEqual({
        blank: true,
        credential: true,
        device: { deviceId: "dvc_1", teamId: "tem_1" },
        claimCode: false,
        wifiNetwork: "Home"
      })
      await o.deploy(undefined, main, DEVICE_SDK.version, false)
      expect(board.ran).toEqual(expect.arrayContaining(restored))
    })

    it("erases nothing when they can't be read back whole, unless told to erase", async () => {
      const cut = `${sha(credential)} ${credential.slice(0, 20)}`
      for (const [board, answers, read] of [
        [s3, false, "silent"],
        [esp, true, "silent"],
        [esp, true, { stderr: "OSError: 5\r\n" }],
        [esp, true, chip("aa01", file(setup), cut)[READ_KEPT] ?? {}],
        [esp, true, chip("", file(setup), file(credential))[READ_KEPT] ?? {}],
        [esp, true, { stdout: `aa01\r\n${file(setup)}\r\n` }],
        // It runs MicroPython but doesn't answer: only the ROM can tell.
        [esp, false, "silent"]
      ] as const) {
        const fake = new FakeBoard({ ...chip("aa01"), [READ_KEPT]: read })
        fake.answers = answers
        const b = bench(fake, "aa01", board)
        const refused = await fails(b.o.flash(undefined))
        expect(refused).toMatch(/nothing was erased: .*--erase.* claimed as a new device/)
        expect(refused).not.toContain(credential.slice(0, 20))
        expect(b.erased).toEqual([])
        expect(await b.o.flash(undefined, true)).toEqual(none)
        expect(b.erased).toEqual(["aa01"])
      }
    })

    it("counts only a missing file as one the board lacks", () => {
      expect(READ_KEPT).toContain("if _e.errno != 2:\n            raise")
    })

    it("stops a board that is cut off while it prints them, and reads the rest away", async () => {
      class Slow extends FakeBoard {
        left = ["dG9r", "ZW4="]
        stopped = false
        override async write(data: Uint8Array): Promise<void> {
          const text = Buffer.from(data).toString("latin1")
          this.stopped ||= text === "\x03\x03"
          return this.stopped ? Promise.resolve() : super.write(data)
        }
        override async read(): Promise<Uint8Array> {
          const rest = this.stopped ? this.left.shift() : undefined
          return rest === undefined ? super.read() : Buffer.from(rest)
        }
      }
      const slow = new Slow({ ...chip("aa01"), [READ_KEPT]: "silent" })
      await fails(bench(slow).o.flash(undefined))
      expect(slow.left).toEqual([])
    })

    it("flashes a blank ESP32, a sketch, other firmware and one never set up", async () => {
      const nano: Board = { ...esp, vendorId: "2341", productId: "0070" }
      const other = new FakeBoard({
        [PYTHON_NAME]: { stdout: "circuitpython\r\n" },
        [READ_KEPT]: { stderr: "ImportError: no module named 'machine'\r\n" }
      })
      expect(await bench(silent(), "aa01", esp, false).o.flash()).toEqual(none)
      expect(await bench(silent(), "aa01", nano, false).o.flash()).toEqual(none)
      expect(await bench(other, "aa01", esp, false).o.flash()).toEqual(none)
      expect(await bench(empty("aa01")).o.flash()).toEqual(none)
      const onPico = new FakeBoard()
      expect(await bench(onPico, "", pico).o.flash()).toEqual(flashed)
      expect(onPico.ran).toEqual([])
    })

    it("holds them through a failure after the erase, and puts them back on the next flash", async () => {
      // An S3's own USB names it one way while it runs MicroPython and another once erased.
      const b = await interrupted({ ...esp, serialNumber: "441bf6f5521c0000" })
      const blank = { ...esp, serialNumber: "44:1B:F6:F5:52:1C" } as Board
      b.plug(silent(), "aa01", false, blank)
      // The flash works, but the board stops answering before the files are back.
      const failed = await fails(b.o.flash(undefined))
      expect(failed).toMatch(/aren't all back on it yet.*run `qualithm board flash` again/)
      expect(failed).not.toContain(credential)
      const back = empty("aa01")
      b.plug(back, "aa01")
      expect(await b.o.flash(undefined)).toEqual({ ...flashed, kept: both })
      expect(back.ran.slice(-3)).toEqual(restored)
      // Back on the board, they are no longer held.
      expect(await b.o.flash(undefined)).toEqual(none)
    })

    it("puts back the credential a half-finished restore left out", async () => {
      const b = bench(
        new FakeBoard({ ...chip("aa01"), [restore.credential]: { stderr: "OSError: 28\r\n" } })
      )
      expect(await fails(b.o.flash(undefined))).toContain("aren't all back")
      const half = new FakeBoard(chip("aa01", file(setup), "-"))
      b.plug(half, "aa01")
      expect(await b.o.flash(undefined)).toEqual({ ...flashed, kept: both })
      expect(half.ran).toContain(restore.credential)
    })

    it("holds nothing when the flash fails before the erase", async () => {
      const b = bench(new FakeBoard(chip("aa01")))
      b.failNext("before")
      expect(await fails(b.o.flash(undefined))).toBe("CliError: the download failed")
      b.plug(empty("aa01"), "aa01")
      expect(await b.o.flash(undefined)).toEqual(none)
    })

    it("still won't erase files nobody read on a board whose older ones it holds", async () => {
      const b = await interrupted()
      b.plug(silent(), "aa01")
      const refused = await fails(b.o.flash(undefined))
      expect(refused).toMatch(
        /nothing was erased\. Its Wi-Fi details and device credential are still held/
      )
      expect(refused).toMatch(/plug it back in and run .* again .*--erase` would throw them away/)
      expect(b.erased).toEqual(["aa01"])
      // Plugged back in, it answers, and they go back.
      b.plug(empty("aa01"), "aa01")
      expect(await b.o.flash(undefined)).toEqual({ ...flashed, kept: both })
    })

    it("never puts one board's files on another, even on the same port with no serial", async () => {
      const bare = { ...esp } as Board
      delete bare.serialNumber
      const b = await interrupted(bare)
      const other = empty("bb02")
      b.plug(other, "bb02")
      expect(await b.o.flash(undefined)).toEqual(none)
      expect(other.ran).not.toContain(restore.credential)
      b.plug(silent(), "bb02", false)
      expect(await b.o.flash(undefined)).toEqual(none)
      // Erasing that other board leaves the first one's files held.
      expect(await b.o.flash(undefined, true)).toEqual(none)
      await b.o.flashImage(undefined, "/tmp/sketch.bin")
      b.plug(empty("aa01"), "aa01")
      expect(await b.o.flash(undefined)).toEqual({ ...flashed, kept: both })
    })

    it("stops when the board read isn't the one about to be erased, or that came back", async () => {
      const b = bench(new FakeBoard(chip("aa01")), "bb02")
      expect(await fails(b.o.flash(undefined))).toMatch(
        /another board answered.*nothing was erased/
      )
      expect(b.erased).toEqual([])
      b.plug(new FakeBoard(chip("aa01")), "aa01")
      const stranger = new FakeBoard(chip("bb02"))
      b.onErase(() => {
        b.plug(stranger, "bb02")
      })
      expect(await fails(b.o.flash(undefined))).toContain("aren't all back")
      expect(stranger.ran).toEqual([CHIP_ID])
    })

    it("refuses to probe or deploy to a board whose files are still held, on any port", async () => {
      const b = await interrupted()
      const moved = { ...esp, serialNumber: undefined, port: "/dev/cu.other" } as unknown as Board
      for (const [port, message] of [
        [
          new FakeBoard(chip("aa01", file(setup), "-")),
          /interrupted: run `qualithm board flash` to/
        ],
        [silent(), /doesn't answer.*run `qualithm board flash` first/]
      ] as const) {
        b.plug(port, "aa01", true, moved)
        expect(await fails(b.o.probe(undefined))).toMatch(message)
        expect(await fails(b.o.deploy(undefined, main, DEVICE_SDK.version, false))).toMatch(message)
      }
      // Another board that answers is none of its business.
      b.plug(empty("bb02"), "bb02")
      expect(await fails(b.o.probe(undefined))).not.toContain("interrupted")
    })

    it("drops held files once the board has its own again", async () => {
      const b = await interrupted()
      b.plug(new FakeBoard({ ...chip("aa01"), [RELEASE]: { stdout: "1.29.0\r\n" } }), "aa01")
      expect(await fails(b.o.probe(undefined))).not.toContain("interrupted")
      b.plug(empty("aa01"), "aa01")
      expect(await b.o.flash(undefined)).toEqual(none)
    })

    it("drops held files when the board is erased or given an image, even if that fails after", async () => {
      for (const work of [
        async (o: Bench["o"]) => o.flash(undefined, true),
        async (o: Bench["o"]) => o.flashImage(undefined, "/tmp/sketch.bin")
      ]) {
        const b = await interrupted()
        b.failNext("after")
        expect(await fails(work(b.o))).toBe("CliError: the write failed")
        b.plug(empty("aa01"), "aa01")
        expect(await b.o.flash(undefined)).toEqual(none)
      }
    })
  })

  it("says an ESP32 would be flashed on a dry run, and probes it as blank", async () => {
    const board = new FakeBoard({ [RELEASE]: { stdout: "1.20.0\r\n" } })
    expect(
      await ops(board, [[esp]]).deploy(
        undefined,
        [{ path: "/main.py", bytes: new Uint8Array() }],
        DEVICE_SDK.version,
        true
      )
    ).toEqual({
      board: { port: "/dev/cu.c3", serialNumber: "54FC019337" },
      written: ["/main.py"],
      removed: [],
      unchanged: 0,
      flashed: "1.29.0"
    })
    const silent = new FakeBoard()
    silent.answers = false
    const repl = { ...fast, enter_timeout_ms: 50, exec_timeout_ms: 50 }
    expect(await ops(silent, [[esp]], { repl }).probe(undefined)).toEqual({
      blank: true,
      credential: false,
      claimCode: false
    })
  })

  it("passes on an error that isn't the board's", async () => {
    const o = ops(new FakeBoard(), [[esp]], {
      open: async () => Promise.reject(new Error("ffi broke"))
    })
    await expect(o.probe(undefined)).rejects.toThrow("ffi broke")
  })

  it("probes a blank board without opening it, and a running one over the REPL", async () => {
    const blank = await ops(new FakeBoard(), [[waiting]]).probe(undefined)
    expect(blank).toEqual({ blank: true, credential: false, claimCode: false })
    const board = new FakeBoard({
      [PROBE]: { stdout: '{"credential": false, "claimCode": true, "wifiNetwork": "Home"}\r\n' }
    })
    expect(await ops(board).probe("abc")).toEqual({
      blank: false,
      credential: false,
      claimCode: true,
      wifiNetwork: "Home"
    })
  })
})

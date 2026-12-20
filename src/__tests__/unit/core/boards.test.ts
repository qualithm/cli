import { describe, expect, it } from "vitest"

import { HEAP_MARKER, heapFloor, heapProbe } from "../../../board/heap.ts"
import type { Board } from "../../../board/pico.ts"
import { defaultRawReplConfig } from "../../../board/raw-repl.ts"
import { DEVICE_SDK } from "../../../board/sdk.ts"
import { PROBE } from "../../../board/sync.ts"
import { boardOps, type DeployResult, pickRunning } from "../../../core/boards.ts"
import { CliError } from "../../../envelope.ts"
import { FakeBoard } from "../board/fake-board.ts"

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
      const board = new FakeBoard({ [RELEASE]: reply })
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
      expect(flashed).toEqual(["-"])
    }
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
    expect(await ops(board, [[esp]]).probe(undefined)).toEqual({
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

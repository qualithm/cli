import { ESPRESSIF_VENDOR_ID, isArduinoSketchPort, sameSerial } from "../board/discover.ts"
import {
  type BeforeErase,
  type Esp32Board,
  type ImageFlashResult,
  MICROPYTHON_ESP32_VERSION,
  type SketchRestart
} from "../board/esp32.ts"
import { MICROPYTHON_PICO_2_W } from "../board/firmware.ts"
import {
  defaultFlashConfig,
  flashImage,
  flashMicroPython,
  type FlashResult,
  isEsp32,
  pickBoard,
  restartSketch
} from "../board/flash.ts"
import { type DeployWarning, heapWarning } from "../board/heap.ts"
import {
  CHIP_ID,
  type Kept,
  type KeptFile,
  keptNames,
  PYTHON_NAME,
  readKept,
  writeKept
} from "../board/keep.ts"
import { openSerial } from "../board/native.ts"
import { type Board, listBoards, resetBoard, runCode } from "../board/pico.ts"
import { defaultRawReplConfig, type RawReplConfig } from "../board/raw-repl.ts"
import { type ControlSerialPort, PortClosedError, type SerialPort } from "../board/serial.ts"
import {
  probeBoard,
  type ProjectFile,
  type Setup,
  type SetupState,
  syncProject,
  type SyncResult
} from "../board/sync.ts"
import { CliError } from "../envelope.ts"
import { type LogPage, released, Taps } from "./taps.ts"

/** A board the core acted on. */
export type BoardRef = { port: string; serialNumber?: string }

/** What `probe` finds on a board. */
export type ProbeResult = SetupState & {
  /** A deploy flashes it first: it runs no MicroPython, or another release. */
  blank: boolean
}

/** What a deploy did to one board. */
export type DeployResult = SyncResult & {
  board: BoardRef
  /** The MicroPython release flashed first, when the board was blank. */
  flashed?: string
  /** What the deploy found that may stop the program working, such as too little memory for TLS. */
  warnings?: DeployWarning[]
}

/** What the core does with boards; the real machine by default, fakes in tests. */
export type BoardOps = {
  list: () => Promise<Board[]>
  /**
   * Puts MicroPython on a board. An ESP32 keeps its Wi-Fi details and device credential unless
   * `erase` is set; its other files go.
   */
  flash: (serialNumber?: string, erase?: boolean) => Promise<KeptFlash>
  /** Writes a whole-flash image file to an ESP32, such as a compiled Arduino sketch. */
  flashImage: (serialNumber: string | undefined, path: string) => Promise<ImageFlashResult>
  /** Restarts a board and resolves once it is back running. */
  reset: (serialNumber?: string) => Promise<BoardRef>
  /** Runs Python on a board and returns what it printed. */
  run: (
    serialNumber: string | undefined,
    code: string
  ) => Promise<{ board: BoardRef; output: string }>
  /** Reads a board's output after sequence number `after`, waiting up to `waitMs` for some. */
  logs: (
    serialNumber: string | undefined,
    after: number,
    waitMs: number,
    limit: number
  ) => Promise<LogPage>
  /** Types text into a board's console. */
  write: (serialNumber: string | undefined, data: string) => Promise<BoardRef>
  /**
   * Makes a board's files match a project and the device SDK sent with it, and restarts it,
   * flashing MicroPython first when the board is blank. `sdk` is the SDK release among `files`.
   */
  deploy: (
    serialNumber: string | undefined,
    files: ProjectFile[],
    sdk: string,
    dryRun: boolean,
    setup?: Setup
  ) => Promise<DeployResult>
  /** What a board holds for joining the platform; a blank board holds nothing. */
  probe: (serialNumber: string | undefined) => Promise<ProbeResult>
  /**
   * Closes a board's port once any verb on it has finished, and leaves it closed until
   * `reconnect`, so another program can use the board.
   */
  release: (serialNumber: string) => Promise<Released>
  /** Lets the core use a released board's port again. */
  reconnect: (serialNumber: string) => Promise<Released>
  /** Releases every port the operations hold open. */
  close: () => Promise<void>
}

/** The board a `release` or `reconnect` named. */
export type Released = { serialNumber: string }

/** What a flash left on the board, and the files an ESP32 kept: none when the list is empty. */
export type KeptFlash = FlashResult & { kept?: string[] }

/** What the board operations reach for. */
export type BoardDeps = {
  list: () => Promise<Board[]>
  open: (path: string) => Promise<SerialPort | ControlSerialPort>
  /** `beforeErase` is called just before an ESP32 is erased; throwing stops the flash. */
  flash: (serialNumber?: string, beforeErase?: BeforeErase) => Promise<FlashResult>
  flashImage: (
    serialNumber: string | undefined,
    path: string,
    beforeErase?: BeforeErase
  ) => Promise<ImageFlashResult>
  /** Restarts an ESP32 running an Arduino sketch, which has no REPL to ask. */
  restartSketch?: (serialNumber: string | undefined) => Promise<SketchRestart>
  repl: RawReplConfig
  /** How long a reset board may take to come back running. */
  appear_timeout_ms: number
  poll_ms: number
  sleep: (ms: number) => Promise<void>
  /** How long one log read waits for bytes. */
  read_wait_ms: number
  /** How long an ESP32 restarting on its bridge's port stays quiet once it has booted. */
  boot_quiet_ms: number
  /** The longest an ESP32's port stays open after a reset, waiting for it to boot. */
  boot_timeout_ms: number
  /** How many output chunks each board's buffer keeps. */
  max_chunks: number
}

/** A board that runs MicroPython, or an ESP32 that may: a verb finds out when it talks to it. */
type Running = Extract<Board, { state: "micropython" | "esp32" }>

/**
 * Picks the running board a verb acts on: the one with `serialNumber`, or the only one. An ESP32
 * counts, since its USB identity doesn't say whether it runs MicroPython.
 *
 * @param boards - the boards plugged in
 * @param serialNumber - which board, when more than one is plugged in
 * @returns the board
 * @throws {CliError} when no running board matches, or several do and none is named
 */
export function pickRunning(boards: Board[], serialNumber?: string): Running {
  const running = boards.filter((b): b is Running => b.state !== "bootsel")
  if (serialNumber !== undefined) {
    const board = running.find(
      (b) => b.serialNumber !== undefined && sameSerial(b.serialNumber, serialNumber)
    )
    if (board === undefined) {
      throw new CliError(`no running board with serial number ${serialNumber}`, "not_found")
    }
    return board
  }
  const [only, ...others] = running
  if (only === undefined) {
    const waiting = boards.some((b) => b.state === "bootsel")
    throw new CliError(
      waiting
        ? "the board is in BOOTSEL and runs nothing yet: flash it first"
        : "no board found: plug in an ESP32, or a Pico 2 W running MicroPython",
      "not_found"
    )
  }
  if (others.length > 0) {
    throw new CliError(
      `${String(running.length)} boards are running: name one by its serial number`,
      "usage"
    )
  }
  return only
}

function ref(board: Running): BoardRef {
  return {
    port: board.port,
    ...(board.serialNumber === undefined ? {} : { serialNumber: board.serialNumber })
  }
}

function same(a: Running, b: Board): b is Running {
  if (b.state === "bootsel") {
    return false
  }
  return a.serialNumber === undefined || b.serialNumber === undefined
    ? b.port === a.port
    : sameSerial(a.serialNumber, b.serialNumber)
}

/** Prints how long the board has run since it last started. */
const UPTIME = "import time\nprint(time.ticks_ms())"

async function backRunning(
  deps: BoardDeps,
  board: Running,
  resetAt: number,
  restartedSince: (board: Running, at: number) => Promise<boolean>
): Promise<Running> {
  if (board.state === "esp32") {
    // Its USB-serial bridge or USB JTAG stays on USB while the chip restarts, and the reset
    // already read the chip's boot to the end.
    return board
  }
  // The board drops off USB as it restarts; wait for it to leave, then to return.
  const deadline = Date.now() + deps.appear_timeout_ms
  let gone = false
  for (;;) {
    const found = (await deps.list()).find((b) => same(board, b))
    if (found === undefined) {
      gone = true
    } else if (gone) {
      return found
    }
    if (Date.now() >= deadline) {
      // A board can drop off USB and return between two lists, so one never seen gone may still
      // have restarted: its uptime says.
      if (!gone && found !== undefined && (await restartedSince(found, resetAt))) {
        return found
      }
      throw new CliError(
        gone
          ? "the board didn't come back running MicroPython in time"
          : "the board didn't restart: it never left USB",
        "unavailable"
      )
    }
    await deps.sleep(deps.poll_ms)
  }
}

/**
 * Reads an ESP32's port until the chip has booted after a reset: until it has printed something
 * and then gone quiet, or for at most `boot_timeout_ms`. An ESP32-C6 on its USB JTAG halts in
 * its ROM when the port closes while it boots.
 *
 * @param port - the board's open port
 * @param deps - the timings
 */
async function awaitBoot(port: SerialPort, deps: BoardDeps): Promise<void> {
  const deadline = Date.now() + deps.boot_timeout_ms
  let heard = false
  let quietSince = Date.now()
  while (Date.now() < deadline) {
    let bytes: Uint8Array
    try {
      bytes = await port.read(deps.read_wait_ms)
    } catch (error) {
      if (error instanceof PortClosedError) {
        return
      }
      throw error
    }
    if (bytes.length > 0) {
      heard = true
      quietSince = Date.now()
    } else if (heard && Date.now() - quietSince >= deps.boot_quiet_ms) {
      return
    }
  }
}

/**
 * Board operations over `deps`.
 *
 * @param deps - what to reach for
 * @returns the operations
 */
export function boardOps(deps: BoardDeps): BoardOps {
  const open = async (board: Running): Promise<SerialPort> => {
    const port = await deps.open(board.port)
    // An ESP32's USB-serial bridge or USB JTAG wires DTR and RTS to the chip's EN and boot pins,
    // and macOS can open the port with EN held low, so the chip sits halted in its ROM.
    if (board.state === "esp32" && "setSignals" in port) {
      if (board.vendorId === ESPRESSIF_VENDOR_ID) {
        await port.setSignals({ dtr: false, rts: false })
      } else if (isArduinoSketchPort(board)) {
        // A sketch's own USB port drives no pins, and its serial output waits for DTR.
        await port.setSignals({ dtr: true, rts: false })
      } else {
        // A bridge drives DTR before RTS. Dropping both at once passes through RTS high with DTR
        // low, which pulls EN low and restarts the chip; releasing RTS first never does
        // (qualithm/pm#3667). The port then closes with both low, so closing changes nothing.
        await port.setSignals({ rts: false })
        await port.setSignals({ dtr: false })
      }
    }
    return port
  }
  const taps = new Taps({ ...deps, open, pick: pickRunning })
  const restartedSince = async (board: Running, at: number): Promise<boolean> => {
    const port = await open(board)
    try {
      const uptime = Number((await runCode(port, UPTIME, deps.repl)).trim())
      return Number.isFinite(uptime) && uptime < Date.now() - at
    } catch (error) {
      if (error instanceof CliError || error instanceof PortClosedError) {
        return false
      }
      throw error
    } finally {
      await port.close()
    }
  }
  // A board whose port was released is another program's until it's reconnected.
  const refuse = (board: Board): void => {
    if (board.serialNumber !== undefined && taps.isReleased(board.serialNumber)) {
      throw released(board.serialNumber)
    }
  }
  const withBoard = async <T>(
    serialNumber: string | undefined,
    work: (port: SerialPort, board: Running) => Promise<T>
  ): Promise<{ board: Running; result: T }> => {
    const board = pickRunning(await deps.list(), serialNumber)
    refuse(board)
    const port = await open(board)
    try {
      return { board, result: await work(port, board) }
    } finally {
      await port.close()
    }
  }
  // An ESP32's USB identity doesn't say what it runs; a Pico running MicroPython says so itself.
  const runsMicroPython = async (board: Board): Promise<boolean> => {
    if (board.state !== "esp32") {
      return true
    }
    try {
      const { result } = await withBoard(board.serialNumber, async (port) =>
        runCode(port, "import os\nprint(os.uname().release)", deps.repl)
      )
      return result.trim() === MICROPYTHON_ESP32_VERSION
    } catch (error) {
      if (error instanceof CliError) {
        return false
      }
      throw error
    }
  }
  /** What flashes erased from boards and haven't put back, by the chip's ID. Never on disk. */
  const unrestored = new Map<string, KeptFile[]>()
  /**
   * What an ESP32's flash would erase; undefined when the board doesn't answer as MicroPython, so
   * the flash itself must look for files.
   */
  const toKeep = async (board: Esp32Board): Promise<Kept | undefined> => {
    if (board.state === "esp32" && isArduinoSketchPort(board)) {
      return undefined
    }
    const port = await open(board)
    try {
      if (board.state === "esp32") {
        try {
          if ((await runCode(port, PYTHON_NAME, deps.repl)).trim() !== "micropython") {
            return undefined
          }
        } catch (error) {
          if (error instanceof CliError) {
            return undefined
          }
          throw error
        }
      }
      return await readKept(port, deps.repl)
    } catch (error) {
      if (!(error instanceof CliError || error instanceof PortClosedError)) {
        throw error
      }
      throw new CliError(
        "the board's Wi-Fi details and device credential couldn't be read, so nothing was erased: unplug it, plug it back in and try again, or run `qualithm board flash --erase` to go ahead without them: the board loses its Wi-Fi details and credential, and must be claimed as a new device",
        "unavailable"
      )
    } finally {
      await port.close()
    }
  }
  const namesHeld = (id: string): string => keptNames((unrestored.get(id) ?? []).map((f) => f.path))
  /** Puts back what's held for the chip `id`, once it answers as that chip. */
  const restore = async (serialNumber: string | undefined, id: string): Promise<string[]> => {
    const files = unrestored.get(id)
    if (files === undefined) {
      return []
    }
    try {
      await withBoard(serialNumber, async (port) => {
        if ((await runCode(port, CHIP_ID, deps.repl)).trim() !== id) {
          throw new CliError("another board answered", "conflict")
        }
        await writeKept(port, files, deps.repl)
      })
    } catch (error) {
      if (!(error instanceof CliError || error instanceof PortClosedError)) {
        throw error
      }
      throw new CliError(
        `the board was flashed, but its ${namesHeld(id)} aren't all back on it yet. They are held on this computer until \`qualithm core\` stops: run \`qualithm board flash\` again to put them back`,
        "unavailable"
      )
    }
    unrestored.delete(id)
    return files.map((f) => f.path)
  }
  const flashKeeping = async (
    target: Board,
    serialNumber: string | undefined,
    erase: boolean
  ): Promise<KeptFlash> => {
    if (!isEsp32(target)) {
      return deps.flash(serialNumber)
    }
    const found = erase ? undefined : await toKeep(target)
    let chip = ""
    // Only the ROM knows for certain which chip is about to be erased, and when.
    const beforeErase: BeforeErase = async ({ id, holdsFiles }) => {
      if (erase) {
        unrestored.delete(id)
        return
      }
      if (found === undefined && (await holdsFiles())) {
        const kept = namesHeld(id)
        if (kept !== "") {
          throw new CliError(
            `the board didn't answer, so nothing was erased. Its ${kept} are still held on this computer until \`qualithm core\` stops: unplug it, plug it back in and run \`qualithm board flash\` again to put them back. \`--erase\` would throw them away, and the board must then be claimed as a new device`,
            "unavailable"
          )
        }
        throw new CliError(
          "the board holds MicroPython files but didn't answer, so nothing was erased: unplug it, plug it back in and try again, or run `qualithm board flash --erase` to go ahead without them: any Wi-Fi details and device credential on it are lost, and it must be claimed as a new device",
          "unavailable"
        )
      }
      if (found !== undefined && found.id !== id) {
        throw new CliError(
          "another board answered on this port, so nothing was erased: leave only the board to flash plugged in and try again",
          "conflict"
        )
      }
      chip = id
      // A flash that put back only some of them left the rest held here.
      const read = found?.files ?? []
      const held = unrestored.get(id) ?? []
      const files = [...read, ...held.filter((h) => !read.some((f) => f.path === h.path))]
      if (files.length > 0) {
        // Held from the erase until they are back, so a flash that fails halfway can be run again.
        unrestored.set(id, files)
      }
    }
    const flash = await deps.flash(serialNumber, beforeErase).catch((error: unknown) => {
      const held = namesHeld(chip)
      if (held === "") {
        throw error
      }
      const reason = error instanceof Error ? error.message : String(error)
      throw new CliError(
        `${reason}. The board's ${held} are held on this computer until \`qualithm core\` stops: run \`qualithm board flash\` again, and they go back on it`,
        error instanceof CliError ? error.code : "error"
      )
    })
    return { ...flash, kept: await restore(flash.serialNumber ?? serialNumber, chip) }
  }
  /**
   * Refuses a board whose files an interrupted flash still holds: a deploy would find it without
   * a credential and claim it as a new device. A board that has them all again needs none held.
   */
  const refuseUnrestored = async (target: Board): Promise<void> => {
    if (unrestored.size === 0 || !isEsp32(target)) {
      return
    }
    const found = await toKeep(target)
    if (found === undefined) {
      throw new CliError(
        "the board doesn't answer, and a flash that was interrupted left a board's Wi-Fi details or device credential held on this computer: run `qualithm board flash` first, which puts them back if they are this board's",
        "unavailable"
      )
    }
    const held = unrestored.get(found.id) ?? []
    if (held.every((h) => found.files.some((f) => f.path === h.path))) {
      unrestored.delete(found.id)
      return
    }
    throw new CliError(
      `the board's ${namesHeld(found.id)} aren't back on it since its flash was interrupted: run \`qualithm board flash\` to put them back`,
      "unavailable"
    )
  }
  return {
    list: deps.list,
    flash: async (serialNumber, erase = false) =>
      taps.hold(async () => {
        const target = pickBoard(await deps.list(), serialNumber)
        refuse(target)
        return flashKeeping(target, serialNumber, erase)
      }),
    flashImage: async (serialNumber, path) =>
      taps.hold(async () => {
        refuse(pickBoard(await deps.list(), serialNumber))
        return deps.flashImage(serialNumber, path, async ({ id }) => {
          unrestored.delete(id)
          return Promise.resolve()
        })
      }),
    reset: async (serialNumber) =>
      taps.hold(async () => {
        const resetAt = Date.now()
        const board = pickRunning(await deps.list(), serialNumber)
        refuse(board)
        if (board.state === "esp32" && isArduinoSketchPort(board)) {
          if (deps.restartSketch === undefined) {
            throw new CliError("restarting an Arduino sketch isn't set up here", "error")
          }
          return deps.restartSketch(board.serialNumber)
        }
        const port = await open(board)
        try {
          await resetBoard(port, deps.repl)
          if (board.state === "esp32") {
            await awaitBoot(port, deps)
          }
        } finally {
          await port.close()
        }
        return ref(await backRunning(deps, board, resetAt, restartedSince))
      }),
    run: async (serialNumber, code) =>
      taps.hold(async () => {
        const { board, result } = await withBoard(serialNumber, async (port) =>
          runCode(port, code, deps.repl)
        )
        return { board: ref(board), output: result }
      }),
    probe: async (serialNumber) =>
      taps.hold(async () => {
        const target = pickBoard(await deps.list(), serialNumber)
        refuse(target)
        const blank = { blank: true, credential: false, claimCode: false }
        if (target.state === "bootsel") {
          return blank
        }
        await refuseUnrestored(target)
        const flashes = !(await runsMicroPython(target))
        try {
          const { result } = await withBoard(serialNumber, async (port) =>
            probeBoard(port, deps.repl)
          )
          // On another MicroPython release, what the board holds is kept through the flash.
          return { blank: flashes, ...result }
        } catch (error) {
          if (flashes && error instanceof CliError) {
            return blank
          }
          throw error
        }
      }),
    deploy: async (serialNumber, files, sdk, dryRun, setup) =>
      taps.hold(async () => {
        let flashed: string | undefined
        const target = pickBoard(await deps.list(), serialNumber)
        refuse(target)
        await refuseUnrestored(target)
        if (target.state === "bootsel" || !(await runsMicroPython(target))) {
          if (dryRun) {
            // A blank board would be flashed, then get every file.
            const written = files.map((f) => f.path)
            const version = isEsp32(target)
              ? MICROPYTHON_ESP32_VERSION
              : MICROPYTHON_PICO_2_W.version
            const at = target.state === "bootsel" ? { port: target.drive } : ref(target)
            return { board: at, written, removed: [], unchanged: 0, flashed: version }
          }
          const flash = await flashKeeping(target, serialNumber, false)
          flashed = flash.version
          // A deploy that named no board took the only blank one; it now has an ID to name.
          serialNumber ??= flash.serialNumber
        }
        const { board, result } = await withBoard(serialNumber, async (port, running) =>
          syncProject(port, files, sdk, {
            dryRun,
            config: deps.repl,
            setup,
            measureHeap: isEsp32(running)
          })
        )
        const warning = result.heap === undefined ? undefined : heapWarning(result.heap)
        return {
          board: ref(board),
          ...result,
          ...(flashed === undefined ? {} : { flashed }),
          ...(warning === undefined ? {} : { warnings: [warning] })
        }
      }),
    logs: async (serialNumber, after, waitMs, limit) =>
      taps.logs(serialNumber, after, waitMs, limit),
    write: async (serialNumber, data) => taps.write(serialNumber, data),
    release: async (serialNumber) => {
      // A board already given away may be in the other program's hands, off this computer's USB.
      if (!taps.isReleased(serialNumber)) {
        pickBoard(await deps.list(), serialNumber)
      }
      await taps.release(serialNumber)
      return { serialNumber }
    },
    reconnect: async (serialNumber) => {
      taps.reconnect(serialNumber)
      return Promise.resolve({ serialNumber })
    },
    close: async () => taps.close()
  }
}

/** The real machine's board operations. */
export function defaultBoardOps(): BoardOps {
  const open = async (path: string): Promise<ControlSerialPort> => openSerial(path)
  return boardOps({
    list: async () => listBoards(),
    open,
    flash: async (serialNumber, beforeErase) =>
      flashMicroPython(defaultFlashConfig(open), serialNumber, undefined, beforeErase),
    flashImage: async (serialNumber, path, beforeErase) =>
      flashImage(defaultFlashConfig(open), serialNumber, path, beforeErase),
    restartSketch: async (serialNumber) => restartSketch(defaultFlashConfig(open), serialNumber),
    repl: defaultRawReplConfig,
    appear_timeout_ms: 30000,
    poll_ms: 250,
    sleep: async (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    read_wait_ms: 100,
    boot_quiet_ms: 1000,
    boot_timeout_ms: 5000,
    max_chunks: 5000
  })
}

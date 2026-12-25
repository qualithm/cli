import { createHash } from "node:crypto"

import { cliText } from "../_hub/cli-text.ts"
import { CliError } from "../envelope.ts"
import { fillText } from "../text.ts"
import { runCode } from "./pico.ts"
import type { RawReplConfig } from "./raw-repl.ts"
import { PortClosedError, type SerialPort } from "./serial.ts"

const { texts } = cliText["messages-board"]

const SETUP = "/qualithm-setup.json"
const CREDENTIAL = "/qualithm-credential.json"

/** What joins a board to the platform: flashing an ESP32 erases it, so it is read before and put back. */
const KEPT = [SETUP, CREDENTIAL] as const

/**
 * Prints the chip's own ID as its ROM gives it, whatever USB calls it. An ESP32-C6's `unique_id`
 * is its 8-byte radio address cut to 6, `ff fe` in the middle and the end lost, so boards can
 * share it: there the Wi-Fi address is the ID.
 */
export const CHIP_ID = `import machine, binascii
_i = machine.unique_id()
if _i[3:5] == b"\\xff\\xfe":
    import network
    _i = network.WLAN(network.STA_IF).config("mac")
print(binascii.hexlify(_i).decode())`

/** Prints what the board's Python is: only `micropython` can run what follows. */
export const PYTHON_NAME = "import sys\nprint(sys.implementation.name)"

/** Defines `_d(path)`, a file's bytes and their SHA-256 as the board computes it. */
const DIGEST = `import os, binascii, hashlib
def _d(p):
    with open(p, "rb") as f:
        b = f.read()
    return b, binascii.hexlify(hashlib.sha256(b).digest()).decode()`

/**
 * Prints the chip's ID, then each kept file's SHA-256 and base64 on one line, or `-` for one the
 * board lacks. Only a missing file counts as lacking: any other failure raises.
 */
export const READ_KEPT = `${CHIP_ID}
${DIGEST}
for _p in ${JSON.stringify(KEPT)}:
    try:
        os.stat(_p)
    except OSError as _e:
        if _e.errno != 2:
            raise
        print("-")
        continue
    _b, _h = _d(_p)
    print(_h, binascii.b2a_base64(_b).decode().strip())`

/** A file read off a board. Its bytes hold a passphrase or a token: they stay in memory. */
export type KeptFile = { path: string; base64: string; sha256: string }

/** What was read off one board. */
export type Kept = {
  /** The chip's own ID, lowercase hex. */
  id: string
  files: KeptFile[]
}

/**
 * Names kept files for a person.
 *
 * @param paths - the files' paths
 * @returns e.g. `Wi-Fi details and device credential`
 */
export function keptNames(paths: readonly string[]): string {
  const names = paths.map((p) => texts[p === SETUP ? "kept-wifi" : "kept-credential"])
  const [first = "", second] = names
  return second === undefined ? first : fillText(texts["kept-both"], { first, second })
}

/** Stops the board printing a file and reads away the rest, so none of it reaches its logs. */
async function discard(port: SerialPort, config: RawReplConfig): Promise<void> {
  try {
    await port.write(Buffer.from("\x03\x03", "latin1"))
    const deadline = Date.now() + config.enter_timeout_ms
    let quietSince = Date.now()
    while (Date.now() < deadline && Date.now() - quietSince < config.interrupt_retry_ms) {
      if ((await port.read()).length > 0) {
        quietSince = Date.now()
      }
    }
  } catch (error) {
    if (!(error instanceof PortClosedError)) {
      throw error
    }
  }
}

/**
 * Reads the board's Wi-Fi details and device credential, before a flash erases them. Each is
 * checked against the hash the board gives, so one cut short on the way is never put back.
 *
 * @param port - the board's open port, running MicroPython
 * @param config - raw REPL timings
 * @returns the chip's ID and the files the board has, none on a board never set up
 * @throws {CliError} when a file can't be read whole; the message never holds what was read
 */
export async function readKept(port: SerialPort, config: RawReplConfig): Promise<Kept> {
  let output: string
  try {
    output = await runCode(port, READ_KEPT, config)
  } catch (error) {
    await discard(port, config)
    throw error
  }
  const [id = "", ...lines] = output.trim().split(/\r?\n/)
  if (lines.length !== KEPT.length || !/^[0-9a-f]+$/.test(id)) {
    throw new CliError(texts["files-cut-short"], "error")
  }
  const files = KEPT.flatMap((path, i) => {
    const line = lines[i]?.trim()
    if (line === "-") {
      return []
    }
    const [sha256 = "", base64 = ""] = line?.split(" ") ?? []
    if (createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex") !== sha256) {
      throw new CliError(fillText(texts["file-cut-short"], { path }), "error")
    }
    return [{ path, base64, sha256 }]
  })
  return { id, files }
}

/**
 * The board-side code that writes one kept file beside its place, checks it and moves it in.
 *
 * @param file - the file
 * @returns the code
 */
export function restoreCode({ path, base64, sha256 }: KeptFile): string {
  const tmp = JSON.stringify(`${path}.qualithm-tmp`)
  return `${DIGEST}
with open(${tmp}, "wb") as _f:
    _f.write(binascii.a2b_base64(${JSON.stringify(base64)}))
if _d(${tmp})[1] != ${JSON.stringify(sha256)}:
    raise OSError("not written whole")
os.rename(${tmp}, ${JSON.stringify(path)})`
}

/**
 * Puts the files {@link readKept} read back on the board, each replaced whole and checked.
 *
 * @param port - the board's open port, running MicroPython
 * @param files - the files
 * @param config - raw REPL timings
 * @throws {CliError} when the board refuses a write
 */
export async function writeKept(
  port: SerialPort,
  files: readonly KeptFile[],
  config: RawReplConfig
): Promise<void> {
  for (const file of files) {
    await runCode(port, restoreCode(file), config)
  }
}

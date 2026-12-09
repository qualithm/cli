/** The Python heap a program holds once `main.py`'s imports have run, on one board. */
export type HeapReading = {
  /** Bytes in use after the imports and a garbage collection. */
  in_use_bytes: number
  /** The board's own description, e.g. `micropython-firmware 0.3.0 with ESP32-C3`. */
  machine: string
}

/** A deploy result's warning: a stable code agents branch on, and what to do about it. */
export type DeployWarning = {
  code: "tls_memory_low"
  message: string
  /** The Python heap in use after `main.py`'s imports. */
  in_use_bytes: number
  /** The most that still leaves room for a TLS handshake on this board. */
  floor_bytes: number
}

/**
 * The most Python heap a program may hold after its imports and still connect over TLS, by the
 * chip the board's description names. Measured on the rig board on the firmware the CLI pins, with
 * a margin below the first failure; a chip measured with room to spare has none.
 */
export const HEAP_FLOORS: readonly (readonly [chip: string, bytes: number])[] = [
  // micropython-firmware 0.3.0: 77,936 bytes connected and 83,120 didn't (qualithm/pm#4037).
  ["ESP32-C3", 72 * 1024]
]

/**
 * The floor for a board.
 *
 * @param machine - the board's own description
 * @returns the floor in bytes, or undefined for a board without one
 */
export function heapFloor(machine: string): number | undefined {
  // Stock MicroPython names the chip ESP32C3; Qualithm's firmware, ESP32-C3.
  const plain = machine.replaceAll("-", "")
  return HEAP_FLOORS.find(([chip]) => plain.includes(chip.replaceAll("-", "")))?.[1]
}

/**
 * The warning a reading earns, if any.
 *
 * @param reading - the heap after `main.py`'s imports
 * @returns a `tls_memory_low` warning when the reading is above its board's floor
 */
export function heapWarning(reading: HeapReading): DeployWarning | undefined {
  const floor = heapFloor(reading.machine)
  if (floor === undefined || reading.in_use_bytes <= floor) {
    return undefined
  }
  const kb = (bytes: number): string => `${String(Math.round(bytes / 1024))} KB`
  return {
    code: "tls_memory_low",
    message:
      `the program holds ${kb(reading.in_use_bytes)} of Python heap after its imports, more than ` +
      `the ${kb(floor)} that leaves room for TLS on this board, so it may fail to connect: ` +
      "make the code smaller, or use an AtomS3 Lite or NanoC6",
    in_use_bytes: reading.in_use_bytes,
    floor_bytes: floor
  }
}

const IMPORT = /^(?:import\s+[\w.]+|from\s+[\w.]+\s+import\s)/

/** A line's code before any comment or second statement; import statements hold no strings. */
const statement = (line: string): string => line.split(/[#;]/, 1)[0]?.trimEnd() ?? ""

/**
 * The top-level import statements of a program, in order, as one block of Python. Comments and any
 * statement after a `;` are dropped, docstrings are skipped, and a parenthesised or continued import
 * that runs over several lines is kept whole.
 *
 * @param source - `main.py`'s source
 * @returns the import statements
 */
export function topLevelImports(source: string): string {
  const lines = source.split(/\r?\n/)
  const kept: string[] = []
  let quote: string | undefined
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ""
    if (quote !== undefined) {
      if (line.includes(quote)) {
        quote = undefined
      }
      continue
    }
    const opens = /^\s*[rRbBuUfF]*("""|''')/.exec(line)
    if (opens?.[1] !== undefined) {
      const rest = line.slice(line.indexOf(opens[1]) + 3)
      if (!rest.includes(opens[1])) {
        quote = opens[1]
      }
      continue
    }
    if (!IMPORT.test(line)) {
      continue
    }
    const code = statement(line)
    kept.push(code)
    const tail = code.slice(code.indexOf(" import ") + 1)
    if (code.startsWith("from ") && tail.includes("(") && !tail.includes(")")) {
      while (++i < lines.length) {
        const next = statement(lines[i] ?? "")
        kept.push(next)
        if (next.includes(")")) {
          break
        }
      }
    } else {
      while (kept.at(-1)?.endsWith("\\") === true && ++i < lines.length) {
        kept.push(statement(lines[i] ?? ""))
      }
    }
  }
  return kept.join("\n")
}

/** Printed before the readings, so output from the program's imports can't be taken for them. */
export const HEAP_MARKER = "qualithm-heap:"

/**
 * Python that runs a program's imports, collects garbage and prints the heap in use and the
 * board's description, one per line.
 *
 * @param imports - the program's import statements
 * @returns the probe
 */
export function heapProbe(imports: string): string {
  return `${imports}\nimport gc as _gc, os as _os\n_gc.collect()\nprint(${JSON.stringify(HEAP_MARKER)})\nprint(_gc.mem_alloc())\nprint(_os.uname().machine)`
}

/**
 * Reads a probe's output.
 *
 * @param stdout - what the probe printed, the imports' own output included
 * @returns the reading, or undefined when the output holds none
 */
export function parseHeapProbe(stdout: string): HeapReading | undefined {
  const at = stdout.lastIndexOf(HEAP_MARKER)
  if (at === -1) {
    return undefined
  }
  const [bytes = "", machine = ""] = stdout
    .slice(at + HEAP_MARKER.length)
    .trim()
    .split(/\r?\n/)
  const inUse = Number(bytes.trim())
  if (!Number.isInteger(inUse) || machine.trim() === "") {
    return undefined
  }
  return { in_use_bytes: inUse, machine: machine.trim() }
}

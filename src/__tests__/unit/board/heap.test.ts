import { describe, expect, it } from "vitest"

import {
  HEAP_FLOORS,
  HEAP_MARKER,
  heapFloor,
  heapProbe,
  heapWarning,
  parseHeapProbe,
  topLevelImports
} from "../../../board/heap.ts"

const C3 = "micropython-firmware 0.3.0 with ESP32-C3"
const c3Floor = HEAP_FLOORS.find(([chip]) => chip === "ESP32-C3")?.[1] ?? 0

describe("topLevelImports", () => {
  it("keeps a program's top-level imports in order and nothing else", () => {
    const source = [
      '"""Reads a sensor."""',
      "import time",
      "from qualithm_device import esp32",
      "import sensors.sht45 as sht, sensors.lis3dh",
      "",
      "def main():",
      "    import gc",
      "    from x import y",
      "important = 1",
      "fromage = 2",
      "main()"
    ].join("\n")
    expect(topLevelImports(source)).toBe(
      [
        "import time",
        "from qualithm_device import esp32",
        "import sensors.sht45 as sht, sensors.lis3dh"
      ].join("\n")
    )
  })

  it("keeps a parenthesised or continued import whole", () => {
    const source = [
      "from qualithm_device import (",
      "    esp32,",
      "    ui,",
      ")",
      "import a, \\",
      "    b",
      "x = 1"
    ].join("\r\n")
    expect(topLevelImports(source)).toBe(
      ["from qualithm_device import (", "    esp32,", "    ui,", ")", "import a, \\", "    b"].join(
        "\n"
      )
    )
  })

  it("drops comments and second statements, and skips docstrings", () => {
    const source = [
      '"""Demo.',
      "",
      "import fake_in_docstring",
      '"""',
      "from machine import Pin  # LED (GPIO 8",
      "import machine; machine.reset()",
      "while True:",
      "    pass",
      "'''one-line''' ",
      "import time"
    ].join("\n")
    expect(topLevelImports(source)).toBe(
      ["from machine import Pin", "import machine", "import time"].join("\n")
    )
  })

  it("returns nothing for a program without imports", () => {
    expect(topLevelImports("print(1)\n")).toBe("")
  })
})

describe("heapProbe and parseHeapProbe", () => {
  it("runs the imports, collects and prints the heap in use and the board", () => {
    const probe = heapProbe("import time")
    expect(probe.startsWith("import time\n")).toBe(true)
    expect(probe).toContain("_gc.collect()")
    expect(probe).toContain(`print(${JSON.stringify(HEAP_MARKER)})`)
    expect(probe).toContain("print(_gc.mem_alloc())")
    expect(probe).toContain("print(_os.uname().machine)")
  })

  it("reads the probe's two lines, and nothing else", () => {
    const reading = { in_use_bytes: 61234, machine: C3 }
    expect(parseHeapProbe(`${HEAP_MARKER}\r\n61234\r\n${C3}\r\n`)).toEqual(reading)
    expect(parseHeapProbe(`booting\r\n42\r\n${HEAP_MARKER}\r\n61234\r\n${C3}\r\n`)).toEqual(reading)
    expect(parseHeapProbe(`61234\r\n${C3}\r\n`)).toBeUndefined()
    expect(parseHeapProbe("")).toBeUndefined()
    expect(parseHeapProbe(`${HEAP_MARKER}\r\noops\r\nboard\r\n`)).toBeUndefined()
    expect(parseHeapProbe(`${HEAP_MARKER}\r\n123\r\n`)).toBeUndefined()
  })
})

describe("heapWarning", () => {
  it("has a floor for the C3 alone", () => {
    expect(heapFloor(C3)).toBe(c3Floor)
    expect(heapFloor("Generic ESP32C3 module with ESP32C3")).toBe(c3Floor)
    expect(c3Floor).toBeGreaterThan(0)
    expect(heapFloor("micropython-firmware 0.3.0 with ESP32-S3")).toBeUndefined()
    expect(heapFloor("Raspberry Pi Pico 2 W with RP2350")).toBeUndefined()
  })

  it("warns above the floor with a stable code, naming the fix", () => {
    const warning = heapWarning({ in_use_bytes: c3Floor + 1, machine: C3 })
    expect(warning).toMatchObject({
      code: "tls_memory_low",
      in_use_bytes: c3Floor + 1,
      floor_bytes: c3Floor
    })
    expect(warning?.message).toContain("make the code smaller, or use an AtomS3 Lite or NanoC6")
  })

  it("says nothing at or under the floor, or on a board without one", () => {
    expect(heapWarning({ in_use_bytes: c3Floor, machine: C3 })).toBeUndefined()
    expect(
      heapWarning({ in_use_bytes: 10_000_000, machine: "Raspberry Pi Pico 2 W with RP2350" })
    ).toBeUndefined()
  })
})

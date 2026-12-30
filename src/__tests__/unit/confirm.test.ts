import { describe, expect, it } from "vitest"

import { COMMANDS, run } from "../../cli.ts"
import { callTool } from "../../mcp.ts"
import { Session } from "../../platform.ts"
import { deleteDevice } from "../../tools/devices.ts"
import { capture, type Captured, DEFAULT_ROUTES, typingTerminal } from "./fake-platform.ts"

const DELETE = ["device", "delete", "dev_1"]

/** A run by a person at a terminal who types `keys`, unless `extra` says otherwise. */
function person(
  keys: string[],
  extra: { stdinIsTTY?: boolean; stdoutIsTTY?: boolean; env?: Record<string, string> } = {}
): Captured {
  const { input } = typingTerminal(keys)
  input.isTTY = extra.stdinIsTTY ?? true
  return capture({
    env: { QUALITHM_API_TOKEN: "qm_tok_x", ...extra.env },
    terminal: { input, outputIsTTY: extra.stdoutIsTTY ?? true }
  })
}

const deletes = (c: Captured): number => c.requests.filter((r) => r.method === "DELETE").length

describe("a delete", () => {
  it("says what goes, and goes on once the person types its name", async () => {
    const c = person(["sensor\r"])
    expect(await run(DELETE, c.io)).toBe(0)
    expect(c.err()).toBe(
      "This deletes sensor and its readings. You can't undo it.\nType its name to go on:  sensor\n"
    )
    expect(c.out()).toBe("device dev_1 deleted\n")
    expect(deletes(c)).toBe(1)
  })

  it("deletes nothing on another name, an empty answer or Ctrl-C", async () => {
    for (const [keys, message, code] of [
      ["dev_2\r", "that isn't its name: nothing was deleted", 2],
      ["\r", "that isn't its name: nothing was deleted", 2],
      ["\x03", "cancelled", 1]
    ] as const) {
      const c = person([keys])
      expect(await run(DELETE, c.io)).toBe(code)
      expect(c.err().endsWith(`qualithm: ${message}\n`)).toBe(true)
      expect(deletes(c)).toBe(0)
    }
  })

  it("asks for the id of a thing with no name", async () => {
    const { input } = typingTerminal(["dev_1\r"])
    const device = { status: 200, body: { data: { id: "dev_1", scopeId: "spc_1", name: "" } } }
    const c = capture(
      { terminal: { input, outputIsTTY: true } },
      { ...DEFAULT_ROUTES, "GET /v1/teams/team_1/devices/dev_1": device }
    )
    expect(await run(DELETE, c.io)).toBe(0)
    expect(c.err()).toContain("This deletes dev_1 and its readings.")
  })

  it("reports a thing that can't be read, without asking or deleting", async () => {
    const c = person([])
    expect(await run(["device", "delete", "dev_9"], c.io)).toBe(4)
    expect(c.err()).toBe("qualithm: not found\n")
    expect(deletes(c)).toBe(0)
  })

  it.each([
    ["--json", [...DELETE, "--json"], {}],
    ["--yes", [...DELETE, "--yes"], {}],
    ["piped input", DELETE, { stdinIsTTY: false }],
    ["piped output", DELETE, { stdoutIsTTY: false }],
    ["a CI job", DELETE, { env: { CI: "true" } }]
  ])("goes ahead without asking with %s", async (_case, args, extra) => {
    const c = person([], extra)
    expect(await run(args, c.io)).toBe(0)
    expect(c.err()).toBe("")
    expect(c.requests.filter((r) => r.path.endsWith("/dev_1")).map((r) => r.method)).toEqual([
      "DELETE"
    ])
  })

  it("only plans it, without asking, with --dry-run", async () => {
    const c = person([])
    expect(await run([...DELETE, "--dry-run"], c.io)).toBe(0)
    expect(c.err()).toBe("")
    expect(c.out()).toContain("Nothing was changed.")
    expect(deletes(c)).toBe(0)
  })

  it("goes ahead without asking where no terminal is given, and through MCP", async () => {
    const c = capture()
    expect(await run(DELETE, c.io)).toBe(0)
    expect(c.err()).toBe("")
    expect(deletes(c)).toBe(1)
    const mcp = capture()
    const newSession = (dryRun: boolean): Session =>
      new Session({ token: "qm_tok_x", dryRun, ...(mcp.io.fetch ? { fetch: mcp.io.fetch } : {}) })
    expect(await callTool(deleteDevice, newSession, { deviceId: "dev_1" })).toMatchObject({
      ok: true
    })
    expect(mcp.requests.at(-1)?.method).toBe("DELETE")
  })

  it("asks for every resource with a delete verb, and only there", () => {
    const asks = COMMANDS.filter((c) => "tool" in c && c.deletes !== undefined)
    const named = COMMANDS.filter((c) => c.path[1] === "delete")
    expect(asks).toEqual(named)
    for (const command of asks) {
      if ("tool" in command) {
        expect(command.deletes?.warning("Freezer 2")).toMatch(
          /^This deletes Freezer 2.*You can't undo it\.$/
        )
        expect(command.deletes?.look.mutating).toBe(false)
      }
    }
  })
})

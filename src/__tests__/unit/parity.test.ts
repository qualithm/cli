import { describe, expect, it } from "vitest"

import { COMMANDS, run, USAGE } from "../../cli.ts"
import { AGENTS_TOOLS } from "../../commands/agents.ts"
import { BOARD_TOOLS } from "../../commands/boards.ts"
import { AGENT_ONLY } from "../../commands/parity.ts"
import { TOOLS } from "../../tools/index.ts"
import { capture } from "./fake-platform.ts"

const withCommand = new Set<string | undefined>([
  ...COMMANDS.flatMap((command) => ("tool" in command ? [command.tool.name] : [])),
  ...Object.values(BOARD_TOOLS),
  ...Object.values(AGENTS_TOOLS)
])

describe("a person at a terminal and an agent", () => {
  it("can do the same things: every tool has a command, or a reason it has none", () => {
    const missing = TOOLS.map((tool) => tool.name).filter(
      (name) => !withCommand.has(name) && !(name in AGENT_ONLY)
    )
    expect(missing, "add a command, or a reason in commands/parity.ts").toEqual([])
  })

  it("has no reason left for a tool that is gone or has a command now", () => {
    const names = new Set(TOOLS.map((tool) => tool.name))
    const stale = Object.keys(AGENT_ONLY).filter(
      (name) => !names.has(name) || withCommand.has(name)
    )
    expect(stale).toEqual([])
    expect(Object.values(AGENT_ONLY).every((reason) => reason.length > 20)).toBe(true)
  })

  it("finds every verb in the help for its resource", async () => {
    for (const command of COMMANDS) {
      const [resource, verb] = command.path
      if (verb === undefined || "refuse" in command) {
        continue
      }
      const c = capture()
      expect(await run(["help", resource], c.io)).toBe(0)
      const verbs = c.out().split("\n\n")[0] ?? ""
      expect(verbs, command.path.join(" ")).toMatch(new RegExp(`(^|[ |])${verb}( |$)`, "m"))
    }
  })

  it("keeps the full list within 100 columns", () => {
    expect(USAGE.split("\n").filter((line) => line.length > 100)).toEqual([])
  })
})

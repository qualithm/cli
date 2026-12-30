import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { COMMANDS, run } from "../../cli.ts"
import { appLink, appOrigin, carryFlags, nextSteps, toRun } from "../../next.ts"
import { capture, DEFAULT_ROUTES, DEVICE } from "./fake-platform.ts"

const COMMANDS_DIR = join(import.meta.dirname, "../../commands")

describe("appOrigin", () => {
  it("is the app beside an API, and nothing for an API at another address", () => {
    expect(appOrigin("https://api.qualithm.com")).toBe("https://app.qualithm.com")
    expect(appOrigin("https://api.dev.qualithm.com/v1")).toBe("https://app.dev.qualithm.com")
    expect(appOrigin("http://localhost:3000")).toBeUndefined()
  })
})

describe("nextSteps", () => {
  it("lines the steps up under a blank line, leaving out those with no value", () => {
    expect(
      nextSteps(["Open it:", appLink("https://app.example.com", "devices", "a/b")], ["See:", "x"])
    ).toBe("\nOpen it:  https://app.example.com/devices/a%2Fb\nSee:      x\n")
    expect(nextSteps(["Open it:", appLink(undefined, "devices")])).toBe("")
    expect(toRun("device", "get", "dev_1")).toBe("qualithm device get dev_1")
  })
})

describe("carryFlags", () => {
  it("adds the flags given to each suggested command that doesn't set them", () => {
    const text =
      "one\n\nqualithm in the data\n\nOpen it:  https://x\nSee it:   qualithm team get a\n"
    expect(carryFlags(text, { team: "t 1", url: undefined })).toBe(
      text.replace("team get a", "team get a --team 't 1'")
    )
    const set = "\n\nSee:  qualithm member list --team t\n"
    expect(carryFlags(set, { team: "t" })).toBe(set)
    expect(carryFlags("deleted\n", { team: "t" })).toBe("deleted\n")
  })
})

describe("results", () => {
  it("suggest commands for the team and API that were named, never with the token", async () => {
    const c = capture()
    const args = ["device", "get", "dev_1", "--team", "team_1", "--token", "qm_tok_y"]
    expect(await run([...args, "--url", "https://api.example.com"], c.io)).toBe(0)
    expect(c.out()).toContain("Open it:              https://app.example.com/scopes/")
    expect(c.out()).toContain(
      "qualithm device capabilities dev_1 --team team_1 --url https://api.example.com\n"
    )
    expect(c.out()).not.toContain("qm_tok_y")
  })

  it("end a device with its app link and what to run next", async () => {
    const c = capture()
    expect(await run(["device", "get", "dev_1"], c.io)).toBe(0)
    expect(c.out()).toMatch(/^id +dev_1\n/)
    expect(
      c
        .out()
        .endsWith(
          "\n\nOpen it:              https://app.qualithm.com/scopes/spc_1/devices/dev_1/overview\n" +
            "See what it reports:  qualithm device capabilities dev_1\n"
        )
    ).toBe(true)
  })

  it("give no app link for an API that has no app beside it", async () => {
    const c = capture()
    const args = ["device", "get", "dev_1", "--url", "http://localhost:3000"]
    expect(await run(args, c.io)).toBe(0)
    expect(c.out()).not.toContain("Open it:")
    expect(c.out()).toContain("qualithm device capabilities dev_1")
  })

  it("end a list with the command that shows one of it, and an empty one with nothing", async () => {
    const c = capture()
    expect(await run(["device", "list"], c.io)).toBe(0)
    expect(c.out().endsWith("\n\nSee one:  qualithm device get dev_1\n")).toBe(true)
    const none = { status: 200, body: { data: { items: [], nextCursor: null } } }
    const empty = capture({}, { ...DEFAULT_ROUTES, "GET /v1/teams/team_1/devices": none })
    expect(await run(["device", "list"], empty.io)).toBe(0)
    expect(empty.out()).toBe("ID  NAME  SCOPE  LEVEL\n")
  })

  it("leave --json as the envelope alone", async () => {
    const one = capture()
    expect(await run(["device", "get", "dev_1", "--json"], one.io)).toBe(0)
    expect(one.out()).toBe(`${JSON.stringify({ ok: true, data: DEVICE })}\n`)
    const plan = capture()
    expect(await run(["device", "delete", "dev_1", "--dry-run", "--json"], plan.io)).toBe(0)
    expect(plan.out()).toBe(
      `${JSON.stringify({
        ok: true,
        dryRun: true,
        action: { method: "DELETE", path: "/v1/teams/team_1/devices/dev_1" }
      })}\n`
    )
    for (const args of [
      ["device", "list"],
      ["device", "create", "--scope", "spc_1"],
      ["scope", "get", "spc_1"],
      ["scope", "create", "--name", "lab", "--zone", "de-fra-a"],
      ["enrollment", "create", "--scope", "spc_1"],
      ["credential", "create", "--device", "dev_1"]
    ]) {
      const c = capture()
      expect(await run([...args, "--json"], c.io)).toBe(0)
      expect(c.out().trimEnd().split("\n")).toHaveLength(1)
      expect(JSON.parse(c.out())).toMatchObject({ ok: true })
      expect(c.out()).not.toMatch(/app\.qualithm\.com|qualithm (device|scope|enrollment)/)
    }
  })

  it("name only commands that exist", () => {
    const named = readdirSync(COMMANDS_DIR).flatMap((file) =>
      [
        ...readFileSync(join(COMMANDS_DIR, file), "utf8").matchAll(/toRun\(\s*"(\w+)",\s*"(\w+)"/g)
      ].map(([, resource, verb]) => `${String(resource)} ${String(verb)}`)
    )
    expect(named.length).toBeGreaterThan(5)
    const known = COMMANDS.map((command) => command.path.join(" "))
    expect(named.filter((name) => !known.includes(name))).toEqual([])
  })
})

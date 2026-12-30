import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import { COMMANDS, run, START, USAGE } from "../../cli.ts"
import { BOARD_USAGE } from "../../commands/boards.ts"
import { dash, table, when } from "../../table.ts"
import { VERSION } from "../../version.ts"
import { capture, DEFAULT_ROUTES, fakePlatform, TOKEN } from "./fake-platform.ts"

describe("top level", () => {
  it("prints the version, matching package.json", async () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string }
    expect(VERSION).toBe(pkg.version)
    for (const arg of ["version", "--version", "-v"]) {
      const c = capture()
      expect(await run([arg], c.io)).toBe(0)
      expect(c.out()).toBe(`qualithm ${VERSION}\n`)
    }
  })

  it("starts with common tasks on request, and on stderr with usage exit when bare", async () => {
    for (const args of [["--help"], ["-h"], ["help"]]) {
      const help = capture()
      expect(await run(args, help.io)).toBe(0)
      expect(help.out()).toBe(START)
    }
    const bare = capture()
    expect(await run([], bare.io)).toBe(2)
    expect(bare.err()).toBe(START)
  })

  it("fits the common tasks on one 80 by 24 screen, and names the full list", async () => {
    const lines = START.trimEnd().split("\n")
    // One line of the screen holds the prompt that comes back.
    expect(lines.length).toBeLessThan(24)
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(80)
    expect(START).toContain("qualithm help all")
    const all = capture()
    expect(await run(["help", "all"], all.io)).toBe(0)
    expect(all.out()).toBe(USAGE)
  })

  it("names only commands that exist among the common tasks", async () => {
    const named = [...START.matchAll(/^ {2}qualithm (\S+)(?: (\w+))?/gm)]
    expect(named.length).toBeGreaterThan(5)
    for (const [, first = "", second] of named) {
      const c = capture()
      expect(await run(["help", first], c.io), first).toBe(0)
      if (first !== "help") {
        expect(c.out()).toContain(second ?? first)
      }
    }
  })

  it("rejects an unknown command or verb", async () => {
    const c = capture()
    expect(await run(["gadget"], c.io)).toBe(2)
    expect(c.err()).toMatch(/^qualithm: unknown command "gadget"/)
    const v = capture()
    expect(await run(["token", "frob"], v.io)).toBe(2)
    expect(v.err()).toMatch(/^qualithm: unknown command "token frob"/)
  })

  it("prints one command's help: its verbs, the common flags and its examples", async () => {
    for (const args of [
      ["help", "devices"],
      ["device", "help"],
      ["device", "list", "-h"]
    ]) {
      const c = capture()
      expect(await run(args, c.io)).toBe(0)
      expect(c.out()).toMatch(/^ {2}qualithm device +list \| get <id>/)
      expect(c.out()).toContain("\n\nFlags, accepted by every verb")
      expect(c.out()).toContain("\n\nExamples:\n  qualithm device list --json\n")
      expect(c.out()).not.toContain("invoice")
    }
    const board = capture()
    expect(await run(["help", "board"], board.io)).toBe(0)
    expect(board.out()).toBe(BOARD_USAGE)
    const mcp = capture()
    expect(await run(["help", "mcp"], mcp.io)).toBe(0)
    expect(mcp.out()).toBe(USAGE)
    const exported = capture()
    expect(await run(["export", "--help"], exported.io)).toBe(0)
    expect(exported.out()).toContain("It never includes secrets")
    const unknown = capture()
    expect(await run(["help", "gadget"], unknown.io)).toBe(2)
    expect(unknown.err()).toBe(`qualithm: unknown command "gadget"\n\n${START}`)
  })

  it("has help for every resource with a command", async () => {
    for (const resource of new Set(COMMANDS.map((command) => command.path[0]))) {
      const c = capture()
      expect(await run(["help", resource], c.io)).toBe(0)
      expect(c.out(), resource).toMatch(new RegExp(`^ {2}qualithm ${resource} `))
    }
  })

  it("prints a resource's help with usage exit when the verb is missing", async () => {
    const bare = capture()
    expect(await run(["token"], bare.io)).toBe(2)
    expect(bare.err()).toMatch(/^ {2}qualithm token +list \| revoke <id>/)
  })
})

describe("token list", () => {
  it("prints a table", async () => {
    const c = capture()
    expect(await run(["token", "ls"], c.io)).toBe(0)
    expect(c.out()).toBe(
      table([
        ["ID", "NAME", "ROLE", "STATUS", "EXPIRES", "LAST-USED"],
        ["tok_1", "ci", "your role", "active", "-", "2026-10-20T10:00:00.000Z"]
      ])
    )
  })

  it("passes --cursor on and says how to fetch the next page", async () => {
    const more = { status: 200, body: { data: { items: [TOKEN], nextCursor: "cur_3" } } }
    const c = capture({}, { ...DEFAULT_ROUTES, "GET /v1/teams/team_1/api-tokens": more })
    expect(await run(["token", "list", "--cursor", "cur_2"], c.io)).toBe(0)
    expect(new URLSearchParams(c.requests.at(-1)?.search).get("cursor")).toBe("cur_2")
    expect(c.out().endsWith("more: rerun with --cursor cur_3\n")).toBe(true)
  })

  it("prints one envelope line with --json", async () => {
    const c = capture()
    expect(await run(["api-token", "list", "--json", "--limit", "5"], c.io)).toBe(0)
    const lines = c.out().trimEnd().split("\n")
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      ok: true,
      data: { items: [{ id: "tok_1" }] }
    })
  })

  it("rejects a non-numeric limit", async () => {
    const c = capture()
    expect(await run(["token", "list", "--limit", "two", "--json"], c.io)).toBe(2)
    expect(JSON.parse(c.out())).toEqual({
      ok: false,
      code: "usage",
      message: "--limit must be a whole number"
    })
  })

  it("rejects an unknown flag", async () => {
    const c = capture()
    expect(await run(["token", "list", "--bogus"], c.io)).toBe(2)
    expect(c.err()).toMatch(/^qualithm: unknown option/)
  })

  it("prints help for a verb", async () => {
    const c = capture()
    expect(await run(["token", "list", "-h"], c.io)).toBe(0)
    expect(c.out()).toMatch(/^ {2}qualithm token +list/)
  })

  it("exits with the usage code when no token is set", async () => {
    const c = capture({ env: {} })
    expect(await run(["token", "list"], c.io)).toBe(2)
    expect(c.err()).toBe("qualithm: not logged in: run qualithm login, or set QUALITHM_API_TOKEN\n")
  })

  it("takes the token, URL and team from flags", async () => {
    const { fetch, requests } = fakePlatform()
    const c = capture({ env: {}, fetch })
    const args = ["token", "list", "--token", "qm_tok_y", "--url", "https://api.example.com"]
    expect(await run([...args, "--team", "team_1"], c.io)).toBe(0)
    expect(requests).toEqual([
      {
        method: "GET",
        path: "/v1/teams/team_1/api-tokens",
        search: "",
        userAgent: `qualithm/${VERSION}`
      }
    ])
  })
})

describe("token revoke", () => {
  it("revokes by id", async () => {
    const c = capture()
    expect(await run(["token", "revoke", "tok_1"], c.io)).toBe(0)
    expect(c.out()).toBe("api token tok_1 revoked\n")
  })

  it("prints the planned request on a dry run", async () => {
    const c = capture()
    expect(await run(["token", "rm", "--dry-run", "tok_1"], c.io)).toBe(0)
    expect(c.out()).toBe(
      "Nothing was changed. This would:\n\n  DELETE /v1/teams/team_1/api-tokens/tok_1\n"
    )
  })

  it("requires an id", async () => {
    const c = capture()
    expect(await run(["token", "revoke"], c.io)).toBe(2)
    expect(c.err()).toBe("qualithm: token id is required\n")
  })

  it("reports a team's spent write cap as rate limited, with the API's retry hint", async () => {
    const refusal = {
      status: 429,
      body: { message: "team write rate exceeded: retry after 3s", code: "team_write_limited" }
    }
    const routes = { ...DEFAULT_ROUTES, "DELETE /v1/teams/team_1/api-tokens/tok_1": refusal }
    const plain = capture({}, routes)
    expect(await run(["token", "revoke", "tok_1"], plain.io)).toBe(6)
    expect(plain.err()).toBe("qualithm: team write rate exceeded: retry after 3s\n")
    const json = capture({}, routes)
    expect(await run(["token", "revoke", "tok_1", "--json"], json.io)).toBe(6)
    expect(JSON.parse(json.out())).toEqual({
      ok: false,
      code: "team_write_limited",
      message: "team write rate exceeded: retry after 3s"
    })
  })

  it("passes the platform's own code through, exiting by status", async () => {
    const refusal = {
      status: 409,
      body: { message: "cannot revoke the last owner's token", code: "last_owner" }
    }
    const routes = { ...DEFAULT_ROUTES, "DELETE /v1/teams/team_1/api-tokens/tok_1": refusal }
    const c = capture({}, routes)
    expect(await run(["token", "revoke", "tok_1", "--json"], c.io)).toBe(5)
    expect(JSON.parse(c.out())).toEqual({
      ok: false,
      code: "last_owner",
      message: "cannot revoke the last owner's token"
    })
  })

  it("maps a missing token to the not-found exit code", async () => {
    const c = capture()
    expect(await run(["token", "delete", "tok_2"], c.io)).toBe(4)
    expect(c.err()).toBe("qualithm: not found\n")
  })
})

describe("token create", () => {
  it("sends the builder to the app", async () => {
    const c = capture()
    expect(await run(["token", "new"], c.io)).toBe(2)
    expect(c.err()).toBe("qualithm: create API tokens in the app, on your team page\n")
  })
})

describe("mcp", () => {
  it("serves only the board tools without a token", async () => {
    let names: string[] = []
    const c = capture({
      env: {},
      serveMcp: async (server) => {
        await Promise.resolve()
        names = Object.keys(
          (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools
        )
      }
    })
    expect(await run(["mcp"], c.io)).toBe(0)
    expect(c.err()).toMatch(/^qualithm: not logged in: .*; serving only the board tools\n$/)
    expect(names.sort()).toEqual([
      "board_console",
      "board_logs",
      "connect_agents",
      "deploy_project",
      "disconnect_agents",
      "flash_board",
      "list_boards",
      "reconnect_board",
      "release_board",
      "reset_board"
    ])
  })

  it("serves the tools when a token is set", async () => {
    let served = false
    const c = capture({
      serveMcp: async () => {
        await Promise.resolve()
        served = true
      }
    })
    expect(await run(["mcp", "--team", "team_1"], c.io)).toBe(0)
    expect(served).toBe(true)
  })
})

describe("table cells", () => {
  it("dashes missing values and formats times", () => {
    expect(dash(null)).toBe("-")
    expect(dash("")).toBe("-")
    expect(when(undefined)).toBe("-")
    expect(when("")).toBe("-")
    expect(when(new Date("2026-01-02T03:04:05.000Z"))).toBe("2026-01-02T03:04:05.000Z")
  })
})

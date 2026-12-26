import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import { RecentFailures, Session } from "../../platform.ts"
import { exportTeam, exportTeamTool, type TeamExport } from "../../tools/export.ts"
import {
  AUTHORITY,
  capture,
  CREDENTIAL,
  DEVICE,
  ENROLLMENT,
  fakePlatform,
  type Route,
  SCOPE,
  TOKEN
} from "./fake-platform.ts"

const T = "GET /v1/teams/team_1"
const AT = "2026-10-01T00:00:00.000Z"

const page = (items: unknown[], more: Record<string, unknown> = {}): Route => ({
  status: 200,
  body: { data: { items, nextCursor: null, ...more } }
})
const one = (data: unknown): Route => ({ status: 200, body: { data } })
const refused = (status: number, code: string): Route => ({
  status,
  body: { message: code, code }
})

const DEVICE_2 = { ...DEVICE, id: "dev_2", name: "pump" }

/** A team with something in every list. `futureField` stands for one this client doesn't know. */
const ROUTES: Readonly<Record<string, Route>> = {
  [T]: one({
    id: "team_1",
    name: "Lab",
    permissions: ["token.read", "token.revoke_any"],
    createdAt: AT,
    updatedAt: AT,
    futureField: 1
  }),
  [`${T}/members`]: page([{ id: "mbr_1", accountEmail: "a@example.com" }]),
  [`${T}/invites`]: page([]),
  [`${T}/scopes`]: page([SCOPE]),
  [`${T}/devices`]: [
    page([{ ...DEVICE, futureField: { kept: true } }], { nextCursor: "c1" }),
    page([DEVICE_2])
  ] as unknown as Route,
  [`${T}/capabilities`]: page([{ id: "cap_1" }]),
  [`${T}/device-states`]: page([{ deviceId: "dev_1" }]),
  [`${T}/devices/dev_1/commands`]: page([{ id: "cmd_1", deviceId: "dev_1" }]),
  [`${T}/devices/dev_2/commands`]: page([{ id: "cmd_2", deviceId: "dev_2" }]),
  [`${T}/devices/dev_1/credentials`]: page([CREDENTIAL]),
  [`${T}/devices/dev_2/credentials`]: page([]),
  [`${T}/authorities`]: page([AUTHORITY]),
  [`${T}/enrollments`]: page([ENROLLMENT]),
  [`${T}/dashboards`]: page([{ id: "dsh_1" }, { id: "dsh_2" }]),
  [`${T}/dashboards/dsh_1/share`]: one({ id: "shr_1", dashboardId: "dsh_1" }),
  [`${T}/automations`]: page([{ id: "aut_1" }]),
  [`${T}/automations/aut_1/runs`]: page([{ id: "run_1" }]),
  [`${T}/api-tokens`]: page([TOKEN]),
  [`${T}/support/tickets`]: page([{ id: "tkt_1" }]),
  [`${T}/support/tickets/tkt_1`]: one({ id: "tkt_1", messages: [{ body: "help" }] }),
  [`${T}/usage`]: one({ deviceTotal: 2 }),
  [`${T}/billing/summary`]: one({ tier: "plus" }),
  [`${T}/invoices`]: page([{ id: "inv_1" }]),
  [`${T}/audit-events`]: page([{ id: "aud_1" }])
}

let dir: string
let folder: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qualithm-export-"))
  folder = join(dir, "out")
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const read = (name: string): unknown => JSON.parse(readFileSync(join(folder, name), "utf8"))

const waits: number[] = []
let failures = new RecentFailures()
const host = {
  now: () => new Date(AT),
  sleep: async (ms: number) => {
    waits.push(ms)
    return Promise.resolve()
  }
}

/** Exports a team of `routes` without really waiting between tries. */
async function exported(
  routes: Readonly<Record<string, Route>>
): Promise<{ result: TeamExport; requests: { method: string; path: string }[] }> {
  waits.length = 0
  failures = new RecentFailures()
  const { fetch, requests } = fakePlatform(routes)
  const session = new Session({
    token: "qm_tok_x",
    team: "team_1",
    baseUrl: "https://api.example.com",
    failures,
    fetch
  })
  return { result: await exportTeam(session, { folder }, host), requests }
}

describe("export_team", () => {
  it("writes every kind of record, whole, with a manifest that names each file", async () => {
    const { result, requests } = await exported(ROUTES)

    expect(result).toMatchObject({ folder, complete: true, incomplete: [] })
    expect(result.team).toEqual({ id: "team_1", name: "Lab" })
    expect(readdirSync(folder).sort()).toEqual(
      ["manifest.json", ...result.files.map(({ name }) => name)].sort()
    )
    expect(read("team.json")).toMatchObject({ name: "Lab", futureField: 1 })
    expect(read("devices.json")).toEqual([{ ...DEVICE, futureField: { kept: true } }, DEVICE_2])
    expect(read("device-commands.json")).toEqual([
      { id: "cmd_1", deviceId: "dev_1" },
      { id: "cmd_2", deviceId: "dev_2" }
    ])
    expect(read("invites.json")).toEqual([])
    expect(read("dashboard-shares.json")).toEqual([{ id: "shr_1", dashboardId: "dsh_1" }])
    expect(read("support-tickets.json")).toEqual([{ id: "tkt_1", messages: [{ body: "help" }] }])

    const manifest = read("manifest.json") as Record<string, unknown>
    expect(manifest).toMatchObject({
      version: 1,
      exportedAt: AT,
      api: "https://api.example.com",
      team: { id: "team_1", name: "Lab" },
      complete: true
    })
    expect(manifest).not.toHaveProperty("folder")
    expect(manifest.files).toContainEqual({ name: "devices.json", records: 2 })
    expect(manifest.files).toContainEqual({ name: "invites.json", records: 0 })
    // It only reads.
    expect(new Set(requests.map(({ method }) => method))).toEqual(new Set(["GET"]))
  })

  it("says what no export holds: readings, past usage, secrets and deleted items", async () => {
    await exported(ROUTES)
    const { notIncluded } = read("manifest.json") as { notIncluded: string[] }
    for (const word of [
      "Device readings",
      "past months",
      "Secrets",
      "deleted or revoked",
      "waiting to reach a device",
      "Invoice",
      "claimed",
      "working records"
    ]) {
      expect(notIncluded.some((item) => item.includes(word))).toBe(true)
    }
  })

  it("names every operation it calls", async () => {
    const { requests } = await exported(ROUTES)
    const kinds = new Set(requests.map(({ path }) => path.replace(/(dev|dsh|aut|tkt)_\d/, "x")))
    expect(exportTeamTool.operations).toHaveLength(kinds.size)
  })

  it.skipIf(process.platform === "win32")("lets only its owner open what it writes", async () => {
    const before = process.umask(0)
    try {
      await exported(ROUTES)
    } finally {
      process.umask(before)
    }
    expect(statSync(folder).mode & 0o777).toBe(0o700)
    for (const name of readdirSync(folder)) {
      expect(statSync(join(folder, name)).mode & 0o777, name).toBe(0o600)
    }
  })

  it("leaves an existing folder alone, even an empty one", async () => {
    mkdirSync(folder)
    writeFileSync(join(folder, "devices.json"), "mine")
    await expect(exported(ROUTES)).rejects.toMatchObject({
      code: "usage",
      message: `${folder} already exists: name a new folder`
    })
    expect(readdirSync(folder)).toEqual(["devices.json"])
    expect(readFileSync(join(folder, "devices.json"), "utf8")).toBe("mine")

    rmSync(folder, { recursive: true })
    mkdirSync(folder)
    await expect(exported(ROUTES)).rejects.toMatchObject({ code: "usage" })
    expect(readdirSync(folder)).toEqual([])
  })

  it.skipIf(process.platform === "win32")("doesn't write through a link", async () => {
    const elsewhere = join(dir, "elsewhere")
    symlinkSync(elsewhere, folder)
    await expect(exported(ROUTES)).rejects.toMatchObject({ code: "usage" })
    expect(existsSync(elsewhere)).toBe(false)
  })

  it("says why a folder can't be made", async () => {
    folder = join(dir, "missing", "out")
    await expect(exported(ROUTES)).rejects.toMatchObject({ code: "error" })
    expect(readdirSync(dir)).toEqual([])
  })

  it("removes what it wrote when it fails partway", async () => {
    await expect(
      exported({ ...ROUTES, [`${T}/audit-events`]: refused(401, "unauthorized") })
    ).rejects.toMatchObject({ status: 401 })
    expect(readdirSync(dir)).toEqual([])
  })

  it("keeps the rest when a zone never answers, waiting for it once", async () => {
    const away = refused(503, "backend_unavailable")
    const { result } = await exported({
      ...ROUTES,
      [`${T}/device-states`]: away,
      [`${T}/devices/dev_1/commands`]: away,
      [`${T}/devices/dev_1/credentials`]: away
    })
    const reason = "the platform couldn't answer for all of it: export again"
    expect(result.complete).toBe(false)
    expect(result.incomplete).toEqual([
      { file: "device-states.json", reason },
      { file: "device-commands.json", reason },
      { file: "credentials.json", reason }
    ])
    expect(read("device-states.json")).toEqual([])
    expect(read("device-commands.json")).toEqual([{ id: "cmd_2", deviceId: "dev_2" }])
    expect(waits).toEqual([2_000, 10_000, 30_000, 30_000])
  })

  it("keeps the pages it read when a later one never comes", async () => {
    const { result } = await exported({
      ...ROUTES,
      [`${T}/audit-events`]: [
        page([{ id: "aud_1" }], { nextCursor: "c1" }),
        refused(500, "internal_error")
      ] as unknown as Route
    })
    expect(read("audit-events.json")).toEqual([{ id: "aud_1" }])
    expect(result.incomplete.map(({ file }) => file)).toEqual(["audit-events.json"])
  })

  it("leaves out a single record the platform can't answer for, and says so", async () => {
    const { result } = await exported({
      ...ROUTES,
      [`${T}/usage`]: refused(500, "internal_error")
    })
    expect(existsSync(join(folder, "usage.json"))).toBe(false)
    expect(result.incomplete.map(({ file }) => file)).toEqual(["usage.json"])
  })

  it("doesn't call a member's own tokens everyone's", async () => {
    const { result } = await exported({
      ...ROUTES,
      [T]: one({ id: "team_1", name: "Lab", permissions: ["token.read"] })
    })
    expect(result.incomplete).toEqual([
      { file: "api-tokens.json", reason: "your role sees only your own API tokens" }
    ])
  })

  it("fails when the platform lacks a route, rather than calling its list empty", async () => {
    await expect(
      exported({ ...ROUTES, [`${T}/devices/dev_1/commands`]: refused(404, "route_not_found") })
    ).rejects.toMatchObject({ status: 404 })
    expect(existsSync(folder)).toBe(false)
  })

  it("leaves expected refusals out of a later support ticket, and keeps real ones", async () => {
    await exported({ ...ROUTES, [`${T}/invoices`]: refused(403, "forbidden") })
    expect(failures.recent().errorCodes).toEqual([])
    rmSync(folder, { recursive: true })
    await exported({ ...ROUTES, [`${T}/usage`]: refused(500, "internal_error") })
    expect(failures.recent().errorCodes).toEqual(["internal_error"])
  })

  it("exports the rest when the role can't read something, and says so", async () => {
    const { result } = await exported({
      ...ROUTES,
      [`${T}/invoices`]: refused(403, "forbidden"),
      [`${T}/devices/dev_2/credentials`]: refused(403, "forbidden")
    })
    const reason = "your role can't read this"
    expect(result.complete).toBe(false)
    expect(result.incomplete).toEqual([
      { file: "credentials.json", reason },
      { file: "invoices.json", reason }
    ])
    expect(existsSync(join(folder, "invoices.json"))).toBe(false)
    expect(existsSync(join(folder, "credentials.json"))).toBe(false)
    expect(existsSync(join(folder, "audit-events.json"))).toBe(true)
    expect(read("manifest.json")).toMatchObject({ complete: false, incomplete: result.incomplete })
  })

  it("names the zones a list is missing", async () => {
    const { result } = await exported({
      ...ROUTES,
      [`${T}/audit-events`]: page([{ id: "aud_1" }], { unavailableZones: ["de-fra-a"] })
    })
    expect(result.incomplete).toEqual([
      {
        file: "audit-events.json",
        reason: "no answer from de-fra-a, so this may stop early: export again"
      }
    ])
  })

  it("says a list under an incomplete one is incomplete too", async () => {
    const { result } = await exported({
      ...ROUTES,
      [`${T}/automations`]: page([{ id: "aut_1" }], { unavailableZones: ["de-fra-a"] })
    })
    expect(result.incomplete[1]).toEqual({
      file: "automation-runs.json",
      reason: "automations.json is incomplete, so this is too"
    })
  })

  it("skips a device or a ticket deleted while it runs", async () => {
    const { result } = await exported({
      ...ROUTES,
      [`${T}/support/tickets/tkt_1`]: refused(404, "not_found"),
      [`${T}/devices/dev_1/commands`]: refused(404, "not_found")
    })
    expect(result.complete).toBe(true)
    expect(read("device-commands.json")).toEqual([{ id: "cmd_2", deviceId: "dev_2" }])
  })

  it("waits out the rate limit, and gives up when it doesn't lift", async () => {
    const limited = refused(429, "rate_limited")
    const { result } = await exported({
      ...ROUTES,
      [`${T}/scopes`]: [limited, limited, page([SCOPE])] as unknown as Route
    })
    expect(result.complete).toBe(true)
    expect(waits).toEqual([2_000, 10_000])

    rmSync(folder, { recursive: true })
    await expect(exported({ ...ROUTES, [`${T}/scopes`]: limited })).rejects.toMatchObject({
      status: 429
    })
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThan(60_000)
    expect(existsSync(folder)).toBe(false)
  })
})

describe("qualithm export", () => {
  it("prints the files, what is left out and never the token", async () => {
    const c = capture({}, ROUTES)
    expect(await run(["export", folder, "--team", "team_1"], c.io)).toBe(0)
    expect(c.out()).toMatch(/^FILE +RECORDS\n/)
    expect(c.out()).toMatch(/\ndevices\.json +2\n/)
    expect(c.out()).toContain(`team Lab exported to ${folder}\n`)
    expect(c.out()).toContain("Not included:\n  Device readings.")
    expect(c.out()).toContain("Keep this folder private")
    const written = readdirSync(folder).map((name) => readFileSync(join(folder, name), "utf8"))
    expect(c.out() + c.err() + written.join("")).not.toContain("qm_tok_x")
  })

  it("prints what couldn't be read", async () => {
    const c = capture({}, { ...ROUTES, [`${T}/usage`]: refused(403, "forbidden") })
    expect(await run(["export", folder, "--team", "team_1"], c.io)).toBe(0)
    expect(c.out()).toContain(`team Lab exported in part to ${folder}\n`)
    expect(c.out()).toContain("incomplete: usage.json: your role can't read this\n")
  })

  it("writes nothing on a dry run", async () => {
    const c = capture({}, ROUTES)
    expect(await run(["export", folder, "--team", "team_1", "--dry-run"], c.io)).toBe(0)
    expect(c.out()).toContain(`would export team Lab to ${folder}\n`)
    expect(existsSync(folder)).toBe(false)
  })

  it("refuses on a dry run what the export would refuse", async () => {
    mkdirSync(folder)
    const there = capture({}, ROUTES)
    expect(await run(["export", folder, "--team", "team_1", "--dry-run"], there.io)).toBe(2)
    const orphan = capture({}, ROUTES)
    const path = join(dir, "missing", "out")
    expect(await run(["export", path, "--team", "team_1", "--dry-run"], orphan.io)).toBe(1)
  })

  it("names the folder by the day when given none", async () => {
    const c = capture({}, ROUTES)
    expect(await run(["export", "--team", "team_1", "--dry-run", "--json"], c.io)).toBe(0)
    const { data, dryRun } = JSON.parse(c.out()) as { data: TeamExport; dryRun: boolean }
    expect(dryRun).toBe(true)
    expect(data).not.toHaveProperty("complete")
    expect(basename(data.folder)).toMatch(/^qualithm-export-\d{4}-\d{2}-\d{2}$/)
  })
})

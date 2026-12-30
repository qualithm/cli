import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import type { FetchAPI } from "../../platform.ts"
import { table } from "../../table.ts"
import { capture, DEFAULT_ROUTES, DEVICE, type Reply, type Route } from "./fake-platform.ts"

const dir = mkdtempSync(join(tmpdir(), "qualithm-apply-"))
let files = 0

function manifest(body: string): string {
  files++
  const path = join(dir, `fleet-${String(files)}.yaml`)
  writeFileSync(path, body)
  return path
}

const ONE = "scopes:\n  - id: spc_1\n    devices:\n      - name: gw-1\n"

const pageOf = (items: unknown[], nextCursor: string | null = null): Reply => ({
  status: 200,
  body: { data: { items, nextCursor } }
})

const NEW_DEVICE = { ...DEVICE, id: "dev_new", name: "gw-1" }

const routes = (extra: Record<string, Route> = {}): Record<string, Route> => ({
  ...DEFAULT_ROUTES,
  "GET /v1/teams/team_1/devices": pageOf([]),
  "POST /v1/teams/team_1/devices": { status: 201, body: { data: NEW_DEVICE } },
  ...extra
})

const mutations = (
  c: ReturnType<typeof capture>
): { method: string; path: string; body: unknown }[] =>
  c.requests
    .filter((r) => r.method !== "GET")
    .map((r) => ({ method: r.method, path: r.path, body: r.body }))

const TWO = `${ONE}      - name: gw-2\n`

/** How one create goes wrong: before the platform acts, or after it has made the device. */
type Fault = "unavailable" | "outcome-unknown" | "lost-response"

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  })

/**
 * A platform that keeps the devices it creates, with names unique in their scope, so one run's
 * leftovers are there for the next.
 *
 * @param faults - what goes wrong with each create in turn; `undefined` for nothing
 * @returns its `fetch`, the names it holds and the requests that changed something
 */
function statefulPlatform(faults: (Fault | undefined)[]): {
  fetch: FetchAPI
  names: string[]
  writes: { method: string; key: string | null }[]
} {
  const names: string[] = []
  const writes: { method: string; key: string | null }[] = []
  const fetch: FetchAPI = async (input, init) => {
    await Promise.resolve()
    const { pathname } = new URL(input instanceof Request ? input.url : input.toString())
    const method = init?.method ?? "GET"
    if (method === "GET") {
      return pathname === "/v1/teams"
        ? json(200, { data: { items: [{ id: "team_1" }], nextCursor: null } })
        : json(200, {
            data: {
              items: names.map((name, i) => ({ ...DEVICE, id: `dev_${String(i)}`, name })),
              nextCursor: null
            }
          })
    }
    writes.push({ method, key: new Headers(init?.headers).get("Idempotency-Key") })
    const fault = faults.shift()
    if (fault === "unavailable") {
      return json(503, { message: "try again", code: "backend_unavailable" })
    }
    const { name } = JSON.parse(init?.body as string) as { name?: string }
    const id = `dev_${String(names.length)}`
    const given = name ?? `Device ${id}`
    if (names.includes(given)) {
      return json(409, { message: "name taken", code: "name_taken" })
    }
    names.push(given)
    if (fault === "lost-response") {
      throw new Error("socket hang up")
    }
    return fault === "outcome-unknown"
      ? json(500, { message: "check before sending it again", code: "outcome_unknown" })
      : json(201, { data: { ...DEVICE, id, name: given } })
  }
  return { fetch, names, writes }
}

describe("apply", () => {
  it("creates a missing device under its name in one call", async () => {
    const c = capture({}, routes())
    expect(await run(["apply", manifest(ONE)], c.io)).toBe(0)
    expect(mutations(c)).toEqual([
      {
        method: "POST",
        path: "/v1/teams/team_1/devices",
        body: { scopeId: "spc_1", name: "gw-1" }
      }
    ])
    expect(c.requests.at(-1)?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(c.out()).toBe(
      table([
        ["SCOPE", "DEVICE", "ACTION", "ID"],
        ["spc_1", "gw-1", "create", "dev_new"]
      ])
    )
  })

  it.each<[string, (Fault | undefined)[]]>([
    ["the platform refuses the first create", ["unavailable"]],
    ["the platform refuses the second create", [undefined, "unavailable"]],
    ["the first create's response is lost", ["lost-response"]],
    ["the second create's response is lost", [undefined, "lost-response"]],
    ["the first create's outcome is unknown", ["outcome-unknown"]]
  ])(
    "leaves no unnamed or duplicate device when %s and it is run again",
    async (_label, faults) => {
      const platform = statefulPlatform(faults)
      const path = manifest(TWO)
      const apply = async (): Promise<number> =>
        run(["apply", path], capture({ fetch: platform.fetch }).io)

      expect(await apply()).not.toBe(0)
      expect(["gw-1", "gw-2"]).toEqual(expect.arrayContaining(platform.names))

      expect(await apply()).toBe(0)
      expect(platform.names).toEqual(["gw-1", "gw-2"])

      const sent = platform.writes.length
      expect(await apply()).toBe(0)
      expect(platform.names).toEqual(["gw-1", "gw-2"])
      expect(platform.writes).toHaveLength(sent)

      // A fixed key would replay a failed create's answer to the next run for 24 hours.
      expect(platform.writes.every(({ method, key }) => method === "POST" && key !== null)).toBe(
        true
      )
      expect(new Set(platform.writes.map(({ key }) => key)).size).toBe(sent)
    }
  )

  it("reports a device created since the list was read as existing", async () => {
    const c = capture(
      {},
      routes({
        "POST /v1/teams/team_1/devices": {
          status: 409,
          body: { message: "name taken", code: "name_taken" }
        }
      })
    )
    expect(await run(["apply", manifest(ONE), "--json"], c.io)).toBe(0)
    expect(JSON.parse(c.out())).toEqual({
      ok: true,
      data: [{ scope: "spc_1", device: "gw-1", action: "exists" }]
    })
  })

  it("leaves an existing device alone and prints the results as the envelope's data", async () => {
    const c = capture(
      {},
      routes({ "GET /v1/teams/team_1/devices": pageOf([{ ...DEVICE, name: "gw-1" }]) })
    )
    expect(await run(["apply", manifest(ONE), "--json"], c.io)).toBe(0)
    expect(mutations(c)).toEqual([])
    const lines = c.out().trimEnd().split("\n")
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? "")).toEqual({
      ok: true,
      data: [{ scope: "spc_1", device: "gw-1", action: "exists" }]
    })
  })

  it("walks every page of a scope's devices by cursor, filtered by scope", async () => {
    const c = capture(
      {},
      routes({
        "GET /v1/teams/team_1/devices": [
          pageOf([{ ...DEVICE, name: "gw-0" }], "cur_2"),
          pageOf([{ ...DEVICE, name: "gw-1" }])
        ]
      })
    )
    expect(await run(["apply", manifest(ONE)], c.io)).toBe(0)
    const lists = c.requests.filter((r) => r.path === "/v1/teams/team_1/devices")
    expect(lists.map((r) => new URLSearchParams(r.search).get("cursor"))).toEqual([null, "cur_2"])
    expect(lists.every((r) => new URLSearchParams(r.search).get("scopeId") === "spc_1")).toBe(true)
    expect(mutations(c)).toEqual([])
    expect(c.out()).toContain("exists")
  })

  it("parses a JSON manifest and a scope with no devices", async () => {
    const path = manifest(
      JSON.stringify({ scopes: [{ id: "spc_1", devices: [{ name: "gw-1" }] }, { id: "spc_2" }] })
    )
    const c = capture({}, routes({ "GET /v1/teams/team_1/devices": pageOf([]) }))
    expect(await run(["apply", path, "--json"], c.io)).toBe(0)
    expect(JSON.parse(c.out())).toEqual({
      ok: true,
      data: [{ scope: "spc_1", device: "gw-1", action: "create", id: "dev_new" }]
    })
  })

  it("reports would-create on a dry run without sending a mutation", async () => {
    const c = capture({}, routes())
    expect(await run(["apply", manifest(ONE), "--dry-run"], c.io)).toBe(0)
    expect(mutations(c)).toEqual([])
    expect(c.out()).toBe(
      table([
        ["SCOPE", "DEVICE", "ACTION", "ID"],
        ["spc_1", "gw-1", "would-create", "-"]
      ])
    )
  })

  it("marks the JSON envelope a dry run", async () => {
    const c = capture({}, routes())
    expect(await run(["apply", manifest(ONE), "--dry-run", "--json"], c.io)).toBe(0)
    expect(JSON.parse(c.out())).toEqual({
      ok: true,
      dryRun: true,
      data: [{ scope: "spc_1", device: "gw-1", action: "would-create" }]
    })
  })

  it("passes on a failed list or create", async () => {
    const forbidden = capture(
      {},
      routes({ "GET /v1/teams/team_1/devices": { status: 403, body: { message: "forbidden" } } })
    )
    expect(await run(["apply", manifest(ONE)], forbidden.io)).toBe(3)
    expect(forbidden.err()).toContain("forbidden")

    const conflict = capture(
      {},
      routes({ "POST /v1/teams/team_1/devices": { status: 409, body: { message: "limit" } } })
    )
    expect(await run(["apply", manifest(ONE), "--json"], conflict.io)).toBe(5)
    expect(JSON.parse(conflict.out())).toMatchObject({ ok: false, code: "conflict" })
  })

  it("requires a manifest path", async () => {
    const c = capture()
    expect(await run(["apply"], c.io)).toBe(2)
    expect(c.err()).toBe("qualithm: a manifest path is required\n")
    expect(c.requests).toEqual([])
  })

  it("prints usage on --help", async () => {
    const c = capture()
    expect(await run(["apply", "--help"], c.io)).toBe(0)
    expect(c.out()).toMatch(/^ {2}qualithm apply .*<manifest\.yaml>/)
  })

  it("fails to read a missing manifest", async () => {
    const c = capture()
    expect(await run(["apply", join(dir, "missing.yaml"), "--json"], c.io)).toBe(1)
    expect(JSON.parse(c.out())).toMatchObject({ ok: false, code: "error" })
    expect((JSON.parse(c.out()) as { message: string }).message).toMatch(/^read manifest: /)
  })

  it.each([
    ["malformed YAML", "scopes: [oops\n", /^parse manifest: /],
    ["the wrong shape", "scopes: 5\n", /^parse manifest: scopes: /],
    ["no scopes", "scopes: []\n", /^manifest declares no scopes$/],
    ["an empty file", "", /^manifest declares no scopes$/],
    ["a scope without an id", "scopes:\n  - devices:\n      - name: gw\n", /missing an id$/],
    [
      "a device without a name",
      'scopes:\n  - id: spc_1\n    devices:\n      - name: ""\n',
      /missing a name$/
    ]
  ])("rejects %s as usage", async (_label, body, message) => {
    const c = capture()
    expect(await run(["apply", manifest(body), "--json"], c.io)).toBe(2)
    const result = JSON.parse(c.out()) as { ok: boolean; code: string; message: string }
    expect(result).toMatchObject({ ok: false, code: "usage" })
    expect(result.message).toMatch(message)
    expect(c.requests).toEqual([])
  })
})

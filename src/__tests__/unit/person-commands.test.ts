import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import { moneyCell } from "../../commands/billing.ts"
import type { FetchAPI } from "../../platform.ts"
import {
  capture,
  type Captured,
  DEFAULT_ROUTES,
  fakePlatform,
  type Reply
} from "./fake-platform.ts"

const AT = "2026-12-01T00:00:00.000Z"
const APP = "https://app.qualithm.com"
const T = "/v1/teams/team_1"
const stamps = { createdAt: AT, updatedAt: AT }

const PAYLOAD = {
  trigger: { type: "telemetry", config: { metric: "temperature" } },
  chain: [
    { kind: "condition", config: { op: "gt", value: 8 } },
    { kind: "action", type: "notification", config: {} }
  ]
}
const AUTOMATION = {
  id: "aut_1",
  teamId: "team_1",
  scopeId: null,
  scopeName: null,
  name: "Too warm",
  enabled: true,
  payload: PAYLOAD,
  ...stamps
}
const WIDGET = {
  id: "w1",
  type: "chart",
  title: "Fridge",
  layout: { x: 0, y: 0, w: 4, h: 2 },
  source: { deviceId: "dev_1", metric: "temperature" }
}
const DASHBOARD = {
  id: "dsh_1",
  teamId: "team_1",
  scopeId: null,
  scopeName: null,
  name: "Cold chain",
  payload: [WIDGET],
  ...stamps
}
const TEAM = {
  id: "team_1",
  name: "Acme",
  memberId: "mbr_1",
  memberRole: "owner",
  permissions: [],
  ...stamps
}
const MEMBER = {
  id: "mbr_1",
  accountId: "acc_1",
  teamId: "team_1",
  role: "manager",
  accountEmail: "ada@example.com",
  accountName: "Ada",
  teamName: "Acme",
  ...stamps
}
const INVITE = {
  id: "ivt_1",
  teamId: "team_1",
  teamName: "Acme",
  email: "ada@example.com",
  role: "viewer",
  invitedBy: null,
  inviterName: "Grace",
  expiresAt: AT,
  ...stamps
}
const MEMBERSHIP = {
  id: "mbr_2",
  accountId: "acc_1",
  teamId: "team_1",
  role: "viewer",
  status: "active",
  ...stamps
}
const SENSOR = {
  id: "cap_1",
  deviceId: "dev_1",
  key: "temp",
  type: "sensor",
  config: { metric: "temperature" },
  name: null,
  tags: ["cold"]
}
const RELAY = { ...SENSOR, id: "cap_2", key: "relay", type: "onoff", config: {}, tags: [] }
const COMMAND = {
  id: "cmd_1",
  deviceId: "dev_1",
  topic: "relay/set",
  source: "api",
  status: "sent",
  lastError: null,
  enqueuedAt: AT,
  expiresAt: AT,
  settledAt: null
}
const USED = {
  events: { used: 10, limit: 1000, throttled: false, threshold: 0 },
  automations: { used: 2, limit: 50, throttled: false, threshold: 0 }
}
const PLAN = {
  tier: "plus",
  month: "2026-12",
  limitGrace: null,
  trial: null,
  limits: { events: 1000, automations: 50 },
  usage: USED,
  overage: { enabled: false, reported: { events: 0, automations: 0 }, capCents: null }
}
const usd = (amount: number): Record<string, unknown> => ({ amount, currency: "USD" })

const ok = (data: unknown, status = 200): Reply => ({ status, body: { data } })
const list = (...items: unknown[]): Reply => ok({ items, nextCursor: null })
const done: Reply = { status: 204 }

const ROUTES: Readonly<Record<string, Reply>> = {
  ...DEFAULT_ROUTES,
  "GET /v1/account": ok({
    id: "acc_1",
    email: "ada@example.com",
    name: "Ada",
    termsVersion: "1",
    termsAcceptedVersion: null,
    termsAcceptedAt: null,
    ...stamps
  }),
  "GET /v1/account/communication-preferences": ok({
    blogArticles: false,
    educationResources: true,
    events: false,
    productNewsPromotions: true
  }),
  "GET /v1/account/memberships": list({ ...MEMBERSHIP, teamName: "Acme" }),
  "GET /v1/zones": ok({
    api: "https://api.qualithm.com",
    zones: [
      { id: "us-nyc-a", name: "New York", open: false, api: "", gateway: { host: "a", port: 1 } },
      { id: "sg-sin-a", name: "Singapore", open: true, api: "", gateway: { host: "b", port: 1 } }
    ]
  }),
  "GET /v1/teams": list(TEAM),
  [`GET ${T}`]: ok(TEAM),
  [`PATCH ${T}`]: done,
  [`DELETE ${T}`]: done,
  [`GET ${T}/members`]: list(MEMBER),
  [`GET ${T}/members/mbr_1`]: ok(MEMBER),
  [`POST ${T}/members`]: ok(MEMBERSHIP, 201),
  [`PATCH ${T}/members/mbr_1`]: done,
  [`DELETE ${T}/members/mbr_1`]: done,
  [`GET ${T}/invites`]: list(INVITE),
  [`POST ${T}/invites`]: ok(
    {
      items: [
        { email: "ada@example.com", result: "sent", invite: INVITE },
        { email: "grace@example.com", result: "already_member", invite: null }
      ]
    },
    201
  ),
  [`POST ${T}/invites/ivt_1/resend`]: ok(INVITE),
  [`DELETE ${T}/invites/ivt_1`]: done,
  "POST /v1/invites/lookup": ok({ invite: INVITE, forCaller: true }),
  "POST /v1/invites/accept": ok(MEMBERSHIP),
  [`GET ${T}/automations`]: list(AUTOMATION),
  [`POST ${T}/automations`]: ok(AUTOMATION, 201),
  [`GET ${T}/automations/aut_1`]: ok(AUTOMATION),
  [`PATCH ${T}/automations/aut_1`]: ok(AUTOMATION),
  [`DELETE ${T}/automations/aut_1`]: done,
  [`POST ${T}/automations/aut_1/runs`]: ok({ id: "run_1", status: "pending" }, 202),
  [`POST ${T}/automations/aut_1/trigger-secret`]: ok(
    { url: "https://api.qualithm.com/v1/automations/trigger", secret: "qm_trg_x" },
    201
  ),
  [`POST ${T}/dashboards`]: ok(DASHBOARD, 201),
  [`GET ${T}/dashboards/dsh_1`]: ok(DASHBOARD),
  [`PATCH ${T}/dashboards/dsh_1`]: ok(DASHBOARD),
  [`DELETE ${T}/dashboards/dsh_1`]: done,
  [`GET ${T}/dashboards/dsh_1/share`]: ok({
    id: "shr_1",
    dashboardId: "dsh_1",
    createdBy: null,
    createdAt: AT,
    embedOrigins: []
  }),
  [`GET ${T}/capabilities`]: list(SENSOR, RELAY),
  [`GET ${T}/devices/dev_1/capabilities`]: list(SENSOR, RELAY),
  [`GET ${T}/devices/dev_1/commands`]: list(COMMAND),
  [`POST ${T}/devices/dev_1/commands`]: ok(
    { id: "cmd_1", duplicate: false, status: "pending" },
    202
  ),
  [`GET ${T}/devices/dev_1/telemetry`]: list(
    { bucketStartAt: AT, ts: 1, value: 4.2 },
    { bucketStartAt: "2026-12-01T00:05:00.000Z", ts: 2, value: null }
  ),
  [`GET ${T}/usage`]: ok({
    ...PLAN,
    deviceTotal: 3,
    scopeTotal: 2,
    paymentFailed: null,
    connectedDevices: { connected: 1, limit: 25 }
  }),
  [`GET ${T}/audit-events`]: list({
    id: "aud_1",
    teamId: "team_1",
    actorKind: "member",
    actorId: "mbr_1",
    action: "device.create",
    targetKind: "device",
    targetId: "dev_1",
    metadata: null,
    occurredAt: AT
  }),
  [`GET ${T}/billing/summary`]: ok({
    ...PLAN,
    monthlyTotal: usd(1250),
    upcomingInvoice: null,
    estimated: false,
    cancellation: null,
    slaCredit: null,
    cheaperPlan: null
  }),
  [`GET ${T}/invoices`]: list({
    id: "inv_1",
    teamId: "team_1",
    status: "paid",
    total: usd(900),
    ...stamps
  }),
  [`POST ${T}/billing/tier/preview`]: ok({
    from: "plus",
    to: "pro",
    amountDue: usd(4000),
    nextPaymentAttemptAt: null,
    nextPaymentAttempt: null
  })
}

let folder: string
let automationFile: string
let dashboardFile: string

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "qualithm-commands-"))
  automationFile = join(folder, "automation.json")
  dashboardFile = join(folder, "dashboard.yaml")
  writeFileSync(automationFile, JSON.stringify(PAYLOAD))
  writeFileSync(dashboardFile, JSON.stringify([WIDGET]))
})

afterAll(() => {
  rmSync(folder, { recursive: true })
})

async function ran(...args: string[]): Promise<Captured> {
  const c = capture({}, ROUTES)
  expect(await run(args, c.io), `${args.join(" ")}: ${c.err()}`).toBe(0)
  return c
}

async function refused(...args: string[]): Promise<string> {
  const c = capture({}, ROUTES)
  expect(await run(args, c.io)).toBe(2)
  expect(c.requests).toEqual([])
  return c.err()
}

describe("what a person reads", () => {
  it("shows the account and its email choices", async () => {
    expect((await ran("account", "show")).out()).toMatch(
      /^id +acc_1\nname +Ada\nemail +ada@example\.com\n[^]*\n\nOpen it: {2}https:\/\/app\.qualithm\.com\/account\n$/
    )
    expect((await ran("account", "preferences")).out()).toMatch(
      /^Product news and promotions {2}yes\nBlog articles +no\nGuides +yes\nEvents +no\n\nChange it: {2}https:\/\/app\.qualithm\.com\/account\/communication\n$/
    )
  })

  it("shows teams, roles and zones", async () => {
    expect((await ran("teams", "ls")).out()).toBe(
      "ID      NAME  YOUR ROLE\nteam_1  Acme  owner\n\nSee one:  qualithm team get team_1\n"
    )
    for (const args of [
      ["team", "get"],
      ["team", "get", "team_1"]
    ]) {
      const team = (await ran(...args)).out()
      expect(team).toContain(`Open it:          ${APP}/teams/team_1/settings/general\n`)
      expect(team).toContain("See its members:  qualithm member list --team team_1\n")
    }
    expect((await ran("role", "list")).out()).toBe("TEAM    NAME  ROLE\nteam_1  Acme  viewer\n")
    expect((await ran("zone", "list")).out()).toBe(
      "ID        NAME       OPEN\nus-nyc-a  New York   no\nsg-sin-a  Singapore  yes\n\n" +
        "Create a scope there:  qualithm scope create --name lab --zone sg-sin-a\n"
    )
  })

  it("shows usage, activity and what the plan costs", async () => {
    const usage = (await ran("usage", "get")).out()
    expect(usage).toMatch(/^plan +plus\nmonth +2026-12\nevents +10 of 1000\n/)
    expect(usage).toMatch(/\nconnected +1 of 25\n/)
    expect((await ran("activity", "list")).out()).toContain(`${AT}  device.create  dev_1   mbr_1\n`)
    expect((await ran("billing", "get")).out()).toMatch(/\ntotal +USD 12\.50\n/)
    expect((await ran("billing", "preview", "pro")).out()).toBe(
      "changing from plus to pro adds USD 40.00 to the next bill, before tax\n"
    )
    for (const [amount, said] of [
      [-500, "takes USD 5.00 off the next bill, before tax"],
      [0, "adds nothing to the next bill"]
    ] as const) {
      const preview = ok({ from: "pro", to: "plus", amountDue: usd(amount) })
      const c = capture({}, { ...ROUTES, [`POST ${T}/billing/tier/preview`]: preview })
      expect(await run(["billing", "preview", "plus"], c.io)).toBe(0)
      expect(c.out()).toBe(`changing from pro to plus ${said}\n`)
    }
    expect((await ran("invoice", "list")).out()).toBe(
      `ID     STATUS  TOTAL     CREATED\ninv_1  paid    USD 9.00  ${AT}\n\nSee one:  qualithm invoice document inv_1\n`
    )
    expect(moneyCell({ amount: 500, currency: "JPY" })).toBe("JPY 500")
  })

  it("shows what a device reports, and how to read and control it", async () => {
    const reports = (await ran("device", "capabilities", "dev_1")).out()
    expect(reports).toMatch(/\ncap_1 +dev_1 +temp +sensor +- +cold\n/)
    expect(reports).toContain(
      "\n\nSee its readings:  qualithm device readings dev_1 --metric temperature\n" +
        "Control it:        qualithm device send dev_1 relay <value>\n"
    )
    const all = await ran("capability", "list", "--type", "sensor", "--tag", "cold")
    expect(new URLSearchParams(all.requests.at(-1)?.search).get("type")).toBe("sensor")
    expect(all.out()).toMatch(/^ID +DEVICE +CAPABILITY/)
  })

  it("reads a device's last day unless told a range", async () => {
    const c = await ran("device", "readings", "dev_1", "--metric", "temperature")
    expect(c.out()).toBe(
      `TIME                      TEMPERATURE\n${AT}  4.2\n2026-12-01T00:05:00.000Z  -\n`
    )
    const asked = new URLSearchParams(c.requests.at(-1)?.search)
    const span = Date.parse(asked.get("to") ?? "") - Date.parse(asked.get("from") ?? "")
    expect(span).toBe(86_400_000)
    const ranged = await ran(
      ...["device", "readings", "dev_1", "--metric", "t", "--from", AT],
      ...["--to", "2026-12-02T00:00:00Z", "--bucket", "60", "--agg", "max", "--fill"]
    )
    const query = new URLSearchParams(ranged.requests.at(-1)?.search)
    expect(Object.fromEntries(query)).toMatchObject({
      from: AT,
      bucketSeconds: "60",
      agg: "max",
      fill: "locf"
    })
    const none = capture({}, { ...ROUTES, [`GET ${T}/devices/dev_1/telemetry`]: list() })
    expect(await run(["device", "readings", "dev_1", "--metric", "t", "--to", AT], none.io)).toBe(0)
    expect(none.out()).toBe(`no t readings from 2026-11-30T00:00:00.000Z to ${AT}\n`)
    expect(await refused("device", "readings", "dev_1")).toBe("qualithm: --metric is required\n")
    expect(await refused("device", "readings", "dev_1", "--metric", "t", "--to", "now")).toBe(
      "qualithm: --to must be an RFC 3339 time, like 2026-12-31T00:00:00Z\n"
    )
  })

  it("prints the live events, or says there were none", async () => {
    const stream = (body: string): FetchAPI => {
      const { fetch } = fakePlatform(ROUTES)
      return async (input, init) => {
        const { pathname } = new URL(input instanceof Request ? input.url : input.toString())
        return pathname === `${T}/events` ? new Response(body) : fetch(input, init)
      }
    }
    const c = capture({ fetch: stream('event: state\ndata: {"online":true}\n\n') })
    expect(await run(["event", "watch", "--timeout", "1", "--limit", "5"], c.io)).toBe(0)
    expect(c.out()).toBe('state  {"online":true}\n')
    const none = capture({ fetch: stream("") })
    expect(await run(["event", "watch"], none.io)).toBe(0)
    expect(none.out()).toBe("no events yet: rerun with --timeout to wait longer\n")
  })
})

describe("members and invites", () => {
  it("act in the credential's team, or the one --team names", async () => {
    const c = await ran("member", "list")
    expect(c.requests.at(-1)?.path).toBe(`${T}/members`)
    expect(c.out()).toContain("\n\nSee one:  qualithm member get mbr_1\n")
    const other = capture({}, ROUTES)
    await run(["member", "list", "--team", "team_2"], other.io)
    expect(other.requests.map((r) => r.path)).toEqual(["/v1/teams/team_2/members"])
    const none = capture({}, { ...ROUTES, "GET /v1/teams": list(TEAM, { ...TEAM, id: "team_2" }) })
    expect(await run(["member", "list"], none.io)).toBe(2)
    expect(none.err()).toContain("no single team for this credential")
  })

  it("shows, changes and removes a member", async () => {
    expect((await ran("member", "get", "mbr_1")).out()).toContain(
      `Open it:          ${APP}/teams/team_1/members/mbr_1\nChange the role:  qualithm member update mbr_1 --role <role>\n`
    )
    const changed = await ran("member", "update", "mbr_1", "--role", "viewer")
    expect(changed.requests.at(-1)).toMatchObject({ method: "PATCH", body: { role: "viewer" } })
    expect(changed.out()).toMatch(/^member mbr_1 is now viewer\n/)
    expect((await ran("member", "remove", "mbr_1")).out()).toBe(
      "member mbr_1 removed from the team\n"
    )
  })

  it("invites people and manages what is pending", async () => {
    const made = await ran(
      "invite",
      "create",
      "ada@example.com",
      "grace@example.com",
      "--role",
      "viewer"
    )
    expect(made.requests.at(-1)?.body).toEqual({
      emails: ["ada@example.com", "grace@example.com"],
      role: "viewer"
    })
    expect(made.out()).toMatch(/\ngrace@example\.com {2}already member {2}-\n/)
    expect((await ran("invite", "list")).out()).toMatch(/\nivt_1 +ada@example\.com +viewer /)
    expect((await ran("invite", "resend", "ivt_1")).out()).toBe(
      `invite sent to ada@example.com again: the new link works until ${AT}\n`
    )
    expect((await ran("invite", "revoke", "ivt_1")).out()).toBe(
      "invite ivt_1 revoked: its link no longer works\n"
    )
    expect(await refused("invite", "create", "--role", "viewer")).toBe(
      "qualithm: email address is required\n"
    )
  })

  it("reads and accepts an invite by its link or its token", async () => {
    for (const link of [`${APP}/invites/tok%2D1`, `${APP}/invites/tok-1/?utm=x`, "tok-1"]) {
      const c = await ran("invite", "get", link)
      expect(c.requests.at(-1)?.body).toEqual({ token: "tok-1" })
      expect(c.out()).toContain("\n\nAccept it:  qualithm invite accept tok-1\n")
    }
    expect((await ran("invite", "accept", "tok-1")).out()).toMatch(
      /^joined team team_1 as viewer\n/
    )
    expect(await refused("invite", "get", `${APP}/invites/tok%`)).toBe(
      "qualithm: the invite link is cut short or changed: copy it again from the email\n"
    )
    const other = ok({ invite: INVITE, forCaller: false })
    const c = capture({}, { ...ROUTES, "POST /v1/invites/lookup": other })
    expect(await run(["invite", "get", "tok-1"], c.io)).toBe(0)
    expect(c.out()).toContain("\nthis invite is for ada@example.com: log in with that account")
  })
})

describe("automations", () => {
  it("lists and shows them with their steps", async () => {
    expect((await ran("automation", "list")).out()).toBe(
      "ID     NAME      SCOPE  ENABLED  TRIGGER\naut_1  Too warm  -      yes      telemetry\n\nSee one:  qualithm automation get aut_1\n"
    )
    const one = (await ran("automation", "get", "aut_1")).out()
    expect(one).toContain(
      '\n\nSTEP       TYPE          SETTINGS\ntrigger    telemetry     {"metric":"temperature"}\n'
    )
    expect(one).toContain(`Open it:       ${APP}/automations/aut_1\n`)
  })

  it("creates one from a file or a template", async () => {
    const c = await ran("automation", "create", "--name", "Too warm", "--file", automationFile)
    expect(c.requests.at(-1)?.body).toEqual({ name: "Too warm", payload: PAYLOAD })
    expect(c.out()).toBe(
      `automation aut_1 (Too warm) created\n\nOpen it:  ${APP}/automations/aut_1\nTest it:  qualithm automation test aut_1\n`
    )
    const t = await ran(
      ...["automation", "create", "--name", "A", "--scope", "spc_1"],
      ...["--template", "notify", "--params", '{"threshold":8}']
    )
    expect(t.requests.at(-1)?.body).toEqual({
      name: "A",
      scopeId: "spc_1",
      template: "notify",
      params: { threshold: 8 }
    })
  })

  it("prints the planned change on a dry run, and changes nothing", async () => {
    const c = await ran(
      ...["automation", "create", "--name", "Too warm", "--file", automationFile, "--dry-run"]
    )
    expect(c.out()).toBe(
      `Nothing was changed. This would:\n\n  POST ${T}/automations\n  body: ${JSON.stringify({ name: "Too warm", payload: PAYLOAD })}\n`
    )
    expect(c.requests.filter((r) => r.method !== "GET")).toEqual([])
  })

  it("changes, starts and deletes one", async () => {
    const c = await ran("automation", "update", "aut_1", "--disable")
    expect(c.requests.at(-1)).toMatchObject({ method: "PATCH", body: { enabled: false } })
    expect(c.out()).toMatch(/^automation aut_1 updated\n/)
    const on = await ran("automation", "update", "aut_1", "--enable", "--name", "B")
    expect(on.requests.at(-1)?.body).toEqual({ name: "B", enabled: true })
    expect((await ran("automation", "start", "aut_1")).out()).toBe(
      "run run_1 of automation aut_1 started: pending\n\nSee its outcome:  qualithm automation run aut_1 run_1\n"
    )
    expect((await ran("automation", "delete", "aut_1")).out()).toBe("automation aut_1 deleted\n")
    expect((await ran("automation", "trigger-secret", "aut_1")).out()).toBe(
      "send a POST request to https://api.qualithm.com/v1/automations/trigger, with the secret as its bearer token\nsecret (shown once): qm_trg_x\nan earlier secret for this automation no longer works\n"
    )
  })

  it("refuses a definition it can't send, before any request", async () => {
    const create = ["automation", "create", "--name", "A"]
    expect(await refused(...create)).toContain("set --file to a trigger and chain, or --template")
    expect(await refused(...create, "--file", automationFile, "--template", "x")).toBe(
      "qualithm: --file and --template can't be used together\n"
    )
    expect(await refused(...create, "--file", dashboardFile)).toContain(
      "must hold a trigger and a chain"
    )
    for (const params of ["[1]", "{"]) {
      expect(await refused(...create, "--template", "x", "--params", params)).toContain(
        "--params must be a JSON object"
      )
    }
    const broken = join(folder, "broken.json")
    writeFileSync(broken, "{ trigger: [")
    expect(await refused(...create, "--file", broken)).toContain("is not valid JSON or YAML")
    expect(await refused("automation", "update", "aut_1")).toContain("set --name, --enable")
    expect(await refused("automation", "update", "aut_1", "--enable", "--disable")).toContain(
      "can't be used together"
    )
  })
})

describe("dashboards", () => {
  it("shows one with its widgets, and its sharing", async () => {
    const one = (await ran("dashboard", "get", "dsh_1")).out()
    expect(one).toContain("\n\nWIDGET  TYPE   TITLE\nw1      chart  Fridge\n\n")
    expect(one).toContain(
      `Open it:              ${APP}/dashboards/dsh_1\nSee who can open it:  qualithm dashboard sharing dsh_1\n`
    )
    expect((await ran("dashboard", "sharing", "dsh_1")).out()).toBe(
      `dashboard dsh_1 has had a share link since ${AT}\nno site can embed it\n\nEnd it:  qualithm dashboard unshare dsh_1\n`
    )
  })

  it("creates, changes and deletes one", async () => {
    const c = await ran("dashboard", "create", "--name", "Cold chain", "--file", dashboardFile)
    expect(c.requests.at(-1)?.body).toEqual({ name: "Cold chain", payload: [WIDGET] })
    expect(c.out()).toMatch(/^dashboard dsh_1 \(Cold chain\) created\n\nOpen it: /)
    const u = await ran("dashboard", "update", "dsh_1", "--name", "B")
    expect(u.requests.at(-1)).toMatchObject({ method: "PATCH", body: { name: "B" } })
    expect((await ran("dashboard", "delete", "dsh_1")).out()).toBe("dashboard dsh_1 deleted\n")
    expect(await refused("dashboard", "update", "dsh_1")).toContain("set --name, --scope or --file")
    expect(await refused("dashboard", "create", "--name", "A", "--file", automationFile)).toContain(
      "must hold a list of widgets"
    )
  })

  it("prints the planned change on a dry run, and changes nothing", async () => {
    const c = await ran(
      ...["dashboard", "create", "--name", "Cold chain", "--file", dashboardFile, "--dry-run"]
    )
    expect(c.out()).toBe(
      `Nothing was changed. This would:\n\n  POST ${T}/dashboards\n  body: ${JSON.stringify({ name: "Cold chain", payload: [WIDGET] })}\n`
    )
    expect(c.requests.filter((r) => r.method !== "GET")).toEqual([])
  })
})

describe("device commands", () => {
  it("sends one with a value as JSON or as words, and a key of its own", async () => {
    const c = await ran("device", "send", "dev_1", "relay", "true")
    const body = c.requests.at(-1)?.body as { dedupKey: string }
    expect(body).toMatchObject({ capability: "relay", value: true })
    expect(body.dedupKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(c.out()).toBe(
      "command cmd_1 sent to device dev_1: pending\n\nSee its outcome:  qualithm device command dev_1 cmd_1\n"
    )
    const words = await ran("device", "send", "dev_1", "mode", "eco", "--dedup-key", "k1")
    expect(words.requests.at(-1)?.body).toEqual({
      capability: "mode",
      value: "eco",
      dedupKey: "k1"
    })
    const text = await ran("device", "send", "dev_1", "speed", "1", "--text")
    expect(text.requests.at(-1)?.body).toMatchObject({ capability: "speed", value: "1" })
    const trigger = await ran("device", "send", "dev_1", "reboot")
    expect(trigger.requests.at(-1)?.body).not.toHaveProperty("value")
    const again = ok({ id: "cmd_1", duplicate: true, status: "sent" })
    const d = capture({}, { ...ROUTES, [`POST ${T}/devices/dev_1/commands`]: again })
    expect(await run(["device", "send", "dev_1", "relay", "true"], d.io)).toBe(0)
    expect(d.out()).toMatch(/^command cmd_1 was already sent to device dev_1: sent\n/)
  })

  it("lists them, naming the one to look at", async () => {
    expect((await ran("device", "commands", "dev_1")).out()).toMatch(
      /\n\nSee one: {2}qualithm device command dev_1 cmd_1\n$/
    )
  })
})

describe("teams", () => {
  it("renames and deletes one by id", async () => {
    const c = await ran("team", "update", "team_1", "--name", "New")
    expect(c.requests.at(-1)).toMatchObject({ method: "PATCH", path: T, body: { name: "New" } })
    expect(c.out()).toBe("team team_1 renamed to New\n\nSee it:  qualithm team get team_1\n")
    expect((await ran("team", "delete", "team_1")).out()).toBe("team team_1 deleted\n")
    expect(await refused("team", "delete")).toBe("qualithm: team id is required\n")
  })
})

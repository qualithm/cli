import { describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import { capture, type Captured, DEFAULT_ROUTES, type Route } from "./fake-platform.ts"

const SHARE_PATH = "/v1/teams/team_1/dashboards/dsh_1/share"
const SHARE = {
  id: "shr_1",
  dashboardId: "dsh_1",
  createdBy: "acc_1",
  createdAt: "2026-12-01T00:00:00.000Z",
  embedOrigins: []
}
const DASHBOARD = {
  id: "dsh_1",
  teamId: "team_1",
  scopeId: null,
  scopeName: null,
  name: "lab",
  payload: [],
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z"
}

const cli = (routes: Record<string, Route>, env?: Record<string, string>): Captured =>
  capture(env === undefined ? {} : { env: { QUALITHM_API_TOKEN: "qm_tok_x", ...env } }, {
    ...DEFAULT_ROUTES,
    ...routes
  })

describe("qualithm dashboard embed", () => {
  const patched = (embedOrigins: string[]): Record<string, Route> => ({
    [`PATCH ${SHARE_PATH}`]: { status: 200, body: { data: { ...SHARE, embedOrigins } } }
  })

  it("allows every site named, and says which", async () => {
    const c = cli(patched(["https://a.example", "https://b.example"]))
    const site = "https://a.example, https://b.example,"
    expect(await run(["dashboard", "embed", "dsh_1", "--site", site], c.io)).toBe(0)
    expect(c.requests.at(-1)).toMatchObject({
      method: "PATCH",
      path: SHARE_PATH,
      body: { embedOrigins: ["https://a.example", "https://b.example"] }
    })
    expect(c.out()).toBe(
      "dashboard dsh_1 can be embedded on https://a.example, https://b.example\n"
    )
  })

  it("clears the sites, and says the link still works", async () => {
    const c = cli(patched([]))
    expect(await run(["dashboards", "embed", "dsh_1", "--clear"], c.io)).toBe(0)
    expect(c.requests.at(-1)?.body).toEqual({ embedOrigins: [] })
    expect(c.out()).toBe("no site can embed dashboard dsh_1; its share link still works\n")
  })

  it.each([
    ["neither flag", ["dsh_1"], "--site is required"],
    ["an empty --site", ["dsh_1", "--site", " , "], "--site is required"],
    ["both flags", ["dsh_1", "--site", "https://a.example", "--clear"], "can't be used together"],
    ["no dashboard", ["--clear"], "dashboard id is required"]
  ])("refuses %s, changing nothing", async (_name, args, message) => {
    const c = cli(patched([]))
    expect(await run(["dashboard", "embed", ...args], c.io)).toBe(2)
    expect(c.err()).toContain(message)
    expect(c.requests).toEqual([])
  })

  it("plans the change on a dry run", async () => {
    const c = cli(patched([]))
    expect(await run(["dashboard", "embed", "dsh_1", "--clear", "--dry-run"], c.io)).toBe(0)
    expect(c.out()).toBe(
      `Nothing was changed. This would:\n\n  PATCH ${SHARE_PATH}\n  body: {"embedOrigins":[]}\n`
    )
  })

  it("shows the platform's refusal below the plan that includes embedding", async () => {
    const message =
      "embedding dashboards comes with the Pro plan: move the team to Pro to embed one"
    const c = cli({
      [`PATCH ${SHARE_PATH}`]: {
        status: 403,
        body: { code: "embed_needs_plan", message }
      }
    })
    const args = ["dashboard", "embed", "dsh_1", "--site", "https://a.example", "--json"]
    expect(await run(args, c.io)).toBe(3)
    expect(JSON.parse(c.out())).toMatchObject({ ok: false, code: "embed_needs_plan", message })
  })
})

describe("qualithm dashboard share, unshare and list", () => {
  const created: Record<string, Route> = {
    [`POST ${SHARE_PATH}`]: { status: 201, body: { data: { ...SHARE, token: "tok" } } }
  }

  it("prints the link and embed code once, and how to allow a site", async () => {
    const c = cli(created, { QUALITHM_API_URL: "https://api.dev.qualithm.com" })
    expect(await run(["dashboard", "share", "dsh_1"], c.io)).toBe(0)
    expect(c.out()).toBe(
      "share link created for dashboard dsh_1\n" +
        "link (shown once): https://app.dev.qualithm.com/shared#tok\n" +
        'embed code (shown once): <iframe src="https://app.dev.qualithm.com/embed/shr_1#tok" title="Dashboard" width="100%" height="600" style="border: 0"></iframe>\n' +
        "to embed it: qualithm dashboard embed dsh_1 --site https://www.example.com\n"
    )
  })

  it("prints the token when the API's app isn't known", async () => {
    const c = cli(created, { QUALITHM_API_URL: "http://localhost:3000" })
    expect(await run(["dashboard", "share", "dsh_1"], c.io)).toBe(0)
    expect(c.out()).toBe("share link created for dashboard dsh_1\ntoken (shown once): tok\n")
  })

  it("ends the link", async () => {
    const c = cli({ [`DELETE ${SHARE_PATH}`]: { status: 204 } })
    expect(await run(["dashboard", "unshare", "dsh_1"], c.io)).toBe(0)
    expect(c.out()).toBe("share link of dashboard dsh_1 revoked, and every embed with it\n")
  })

  it("lists dashboards", async () => {
    const c = cli({
      "GET /v1/teams/team_1/dashboards": {
        status: 200,
        body: { data: { items: [DASHBOARD], nextCursor: null } }
      }
    })
    expect(await run(["dashboard", "list"], c.io)).toBe(0)
    expect(c.out()).toBe(
      "ID     NAME  SCOPE  UPDATED\ndsh_1  lab   -      2026-12-02T00:00:00.000Z\n\nSee one:  qualithm dashboard get dsh_1\n"
    )
  })
})

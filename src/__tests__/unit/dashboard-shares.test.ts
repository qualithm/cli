import { describe, expect, it } from "vitest"

import { callTool } from "../../mcp.ts"
import { type FetchAPI, Session } from "../../platform.ts"
import {
  getDashboardShare,
  getSharedDashboard,
  getSharedDashboardAutomations,
  getSharedDashboardTelemetry,
  getSharedDashboardValues,
  setDashboardEmbedSites,
  shareDashboard,
  streamSharedDashboardEvents,
  unshareDashboard
} from "../../tools/dashboards.ts"
import { UNTOOLED_OPERATIONS } from "../../tools/index.ts"
import type { Tool } from "../../tools/tool.ts"
import { DEFAULT_ROUTES, fakePlatform, type Recorded, type Route } from "./fake-platform.ts"

const SHARE_PATH = "/v1/teams/team_1/dashboards/dsh_1/share"
const SITE = "https://www.example.com"
const SHARE = {
  id: "shr_1",
  dashboardId: "dsh_1",
  createdBy: "acc_1",
  createdAt: "2026-12-01T00:00:00.000Z",
  embedOrigins: [SITE]
}

const ROUTES = {
  ...DEFAULT_ROUTES,
  [`POST ${SHARE_PATH}`]: { status: 201, body: { data: { ...SHARE, token: "shr token" } } },
  [`GET ${SHARE_PATH}`]: { status: 200, body: { data: SHARE } },
  [`PATCH ${SHARE_PATH}`]: { status: 200, body: { data: SHARE } },
  [`DELETE ${SHARE_PATH}`]: { status: 204 },
  "GET /v1/shared/dashboard": { status: 200, body: { data: { name: "lab", widgets: [] } } },
  "GET /v1/shared/dashboard/values": { status: 200, body: { data: { devices: [] } } },
  "GET /v1/shared/dashboard/telemetry": { status: 200, body: { data: { points: [] } } },
  "GET /v1/shared/dashboard/automations": { status: 200, body: { data: { automations: [] } } }
}

const PLAN_MESSAGE =
  "embedding dashboards comes with the Pro plan: move the team to Pro to embed one"
const NEEDS_PLAN = {
  status: 403,
  body: { code: "embed_needs_plan", message: PLAN_MESSAGE }
}

const EVENTS_PATH = "/v1/shared/dashboard/events"

/** A stream that sends `chunks`, then stays open until the request is aborted. */
function openStream(chunks: string[], signal: AbortSignal | null | undefined): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      signal?.addEventListener("abort", () => {
        controller.error(signal.reason)
      })
    }
  })
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } })
}

type Seen = { url: URL; method: string; headers: Headers }

async function call(
  tool: Tool,
  input: unknown,
  options: {
    events?: (init: RequestInit | undefined) => Response
    routes?: Readonly<Record<string, Route>>
    baseUrl?: string | undefined
  } = {}
): Promise<{
  result: Awaited<ReturnType<typeof callTool>>
  seen: Seen[]
  requests: readonly Recorded[]
}> {
  const { events, routes, baseUrl } = options
  const fake = fakePlatform({ ...ROUTES, ...routes })
  const seen: Seen[] = []
  const fetch: FetchAPI = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    seen.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: new Headers(init?.headers)
    })
    return events !== undefined && url.pathname === EVENTS_PATH
      ? events(init)
      : fake.fetch(input, init)
  }
  const result = await callTool(
    tool,
    (dryRun) =>
      new Session({
        token: "qm_tok_x",
        fetch,
        dryRun,
        ...(baseUrl === undefined ? {} : { baseUrl })
      }),
    input
  )
  return { result, seen, requests: fake.requests }
}

describe("dashboard share link tools", () => {
  it("leave no share operation untooled but the app server's own lookup", () => {
    const shares = Object.keys(UNTOOLED_OPERATIONS).filter((id) => id.includes("Share"))
    expect(shares).toEqual(["getSharedEmbed"])
  })

  it("share a dashboard and return its token once", async () => {
    const { result, seen } = await call(shareDashboard, { dashboardId: "dsh_1" })
    expect(result).toMatchObject({ ok: true, data: { token: "shr token" } })
    expect(seen.at(-1)).toMatchObject({ method: "POST", url: { pathname: SHARE_PATH } })
  })

  it("return the link and the embed code for the app beside the API", async () => {
    for (const [baseUrl, app] of [
      [undefined, "https://app.qualithm.com"],
      ["https://api.dev.qualithm.com/", "https://app.dev.qualithm.com"]
    ] as const) {
      const { result } = await call(shareDashboard, { dashboardId: "dsh_1" }, { baseUrl })
      expect(result.data).toMatchObject({
        url: `${app}/shared#shr%20token`,
        embedCode: `<iframe src="${app}/embed/shr_1#shr%20token" title="Dashboard" width="100%" height="600" style="border: 0"></iframe>`
      })
    }
  })

  it("return only the token when the API's app isn't known", async () => {
    const baseUrl = "http://localhost:3000"
    const { result } = await call(shareDashboard, { dashboardId: "dsh_1" }, { baseUrl })
    expect(result.data).toMatchObject({ token: "shr token" })
    expect(result.data).not.toHaveProperty("url")
    expect(result.data).not.toHaveProperty("embedCode")
  })

  it("set and clear the sites that may embed it", async () => {
    for (const sites of [[SITE, "http://localhost:4000"], []]) {
      const { result, requests } = await call(setDashboardEmbedSites, {
        dashboardId: "dsh_1",
        sites
      })
      expect(result).toMatchObject({ ok: true, data: { id: "shr_1" } })
      expect(requests.at(-1)).toMatchObject({
        method: "PATCH",
        path: SHARE_PATH,
        body: { embedOrigins: sites }
      })
    }
  })

  it("plan a change of sites on a dry run, changing nothing", async () => {
    const { result, seen } = await call(setDashboardEmbedSites, {
      dashboardId: "dsh_1",
      sites: [SITE],
      dryRun: true
    })
    expect(result).toMatchObject({
      ok: true,
      dryRun: true,
      action: { method: "PATCH", body: { embedOrigins: [SITE] } }
    })
    expect(seen.some((s) => s.method === "PATCH")).toBe(false)
  })

  it("refuse to set sites without a list, so leaving it out never clears them", async () => {
    const { result, seen } = await call(setDashboardEmbedSites, { dashboardId: "dsh_1" })
    expect(result).toMatchObject({ ok: false, code: "usage" })
    expect(seen).toEqual([])
  })

  it("pass on the platform's refusal below the plan that includes embedding", async () => {
    const { result } = await call(
      setDashboardEmbedSites,
      { dashboardId: "dsh_1", sites: [SITE] },
      { routes: { [`PATCH ${SHARE_PATH}`]: NEEDS_PLAN } }
    )
    expect(result).toMatchObject({ ok: false, code: "embed_needs_plan", message: PLAN_MESSAGE })
  })

  it("plan a share on a dry run, creating nothing", async () => {
    const { result, seen } = await call(shareDashboard, { dashboardId: "dsh_1", dryRun: true })
    expect(result).toMatchObject({ ok: true, dryRun: true, action: { method: "POST" } })
    expect(seen.some((s) => s.method === "POST")).toBe(false)
  })

  it("read a dashboard's share link", async () => {
    const { result } = await call(getDashboardShare, { dashboardId: "dsh_1" })
    expect(result).toMatchObject({
      ok: true,
      data: { dashboardId: "dsh_1", embedOrigins: [SITE] }
    })
  })

  it("revoke a share link, and plan it on a dry run", async () => {
    const revoked = await call(unshareDashboard, { dashboardId: "dsh_1" })
    expect(revoked.result.ok).toBe(true)
    expect(revoked.seen.at(-1)).toMatchObject({ method: "DELETE", url: { pathname: SHARE_PATH } })
    const planned = await call(unshareDashboard, { dashboardId: "dsh_1", dryRun: true })
    expect(planned.seen.some((s) => s.method === "DELETE")).toBe(false)
  })
})

describe("shared dashboard read tools", () => {
  const cases: [string, Tool, Record<string, unknown>, string][] = [
    ["the dashboard", getSharedDashboard, {}, "/v1/shared/dashboard"],
    ["its values", getSharedDashboardValues, {}, "/v1/shared/dashboard/values"],
    ["its automations", getSharedDashboardAutomations, {}, "/v1/shared/dashboard/automations"],
    [
      "a metric's history",
      getSharedDashboardTelemetry,
      { deviceId: "dvc_1", metric: "temp", window: "24h" },
      "/v1/shared/dashboard/telemetry"
    ]
  ]

  it.each(cases)(
    "read %s with the share token in a header, not the URL or the session's token",
    async (_, tool, extra, path) => {
      const { result, seen } = await call(tool, { token: "shr_token", ...extra })
      expect(result.ok).toBe(true)
      const request = seen.find((s) => s.url.pathname === path)
      expect(request?.headers.get("Authorization")).toBe("Share shr_token")
      expect(request?.url.search).not.toContain("shr_token")
    }
  )

  it("send the telemetry window and refuse one the API doesn't take", async () => {
    const input = { token: "shr_token", deviceId: "dvc_1", metric: "temp", window: "7d" }
    const { seen } = await call(getSharedDashboardTelemetry, input)
    const params = Object.fromEntries(seen.at(-1)?.url.searchParams ?? [])
    expect(params).toEqual({ deviceId: "dvc_1", metric: "temp", window: "7d" })
    const { result } = await call(getSharedDashboardTelemetry, { ...input, window: "2d" })
    expect(result).toMatchObject({ ok: false, code: "usage" })
  })

  it("refuse a read with no token", async () => {
    const { result } = await call(getSharedDashboard, { token: "" })
    expect(result).toMatchObject({ ok: false, code: "usage" })
  })
})

describe("stream_shared_dashboard_events", () => {
  it("reads up to limit events with the share token", async () => {
    const { result, seen } = await call(
      streamSharedDashboardEvents,
      { token: "shr_token", limit: 2, timeoutMs: 1000 },
      {
        events: (init) =>
          openStream(
            [
              'event: device.state\ndata: {"deviceId":"dvc_1"}\n\n',
              "event: run\n\n",
              "event: x\n\n"
            ],
            init?.signal
          )
      }
    )
    expect(result).toEqual({
      ok: true,
      data: [
        { type: "device.state", data: { deviceId: "dvc_1" } },
        { type: "run", data: null }
      ]
    })
    const request = seen.find((s) => s.url.pathname === EVENTS_PATH)
    expect(request?.headers.get("Authorization")).toBe("Share shr_token")
    expect(request?.headers.get("Accept")).toBe("text/event-stream")
  })

  it("returns what arrived when the timeout ends the read", async () => {
    const { result } = await call(
      streamSharedDashboardEvents,
      { token: "shr_token", limit: 5, timeoutMs: 20 },
      { events: (init) => openStream(["event: a\n\n"], init?.signal) }
    )
    expect(result).toEqual({ ok: true, data: [{ type: "a", data: null }] })
  })

  it("returns nothing from an empty body, with the default limit and timeout", async () => {
    const { result } = await call(
      streamSharedDashboardEvents,
      { token: "shr_token" },
      { events: () => new Response(null, { status: 200 }) }
    )
    expect(result).toEqual({ ok: true, data: [] })
  })
})

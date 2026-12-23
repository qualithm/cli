import { describe, expect, it } from "vitest"

import { callTool } from "../../mcp.ts"
import { type FetchAPI, Session } from "../../platform.ts"
import {
  getDashboardShare,
  getSharedDashboard,
  getSharedDashboardAutomations,
  getSharedDashboardTelemetry,
  getSharedDashboardValues,
  shareDashboard,
  streamSharedDashboardEvents,
  unshareDashboard
} from "../../tools/dashboards.ts"
import { UNTOOLED_OPERATIONS } from "../../tools/index.ts"
import type { Tool } from "../../tools/tool.ts"
import { DEFAULT_ROUTES, fakePlatform } from "./fake-platform.ts"

const SHARE_PATH = "/v1/teams/team_1/dashboards/dsh_1/share"
const SHARE = { dashboardId: "dsh_1", createdAt: "2026-12-01T00:00:00.000Z" }

const ROUTES = {
  ...DEFAULT_ROUTES,
  [`POST ${SHARE_PATH}`]: { status: 201, body: { data: { ...SHARE, token: "shr_token" } } },
  [`GET ${SHARE_PATH}`]: { status: 200, body: { data: SHARE } },
  [`DELETE ${SHARE_PATH}`]: { status: 204 },
  "GET /v1/shared/dashboard": { status: 200, body: { data: { name: "lab", widgets: [] } } },
  "GET /v1/shared/dashboard/values": { status: 200, body: { data: { devices: [] } } },
  "GET /v1/shared/dashboard/telemetry": { status: 200, body: { data: { points: [] } } },
  "GET /v1/shared/dashboard/automations": { status: 200, body: { data: { automations: [] } } }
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
  events?: (init: RequestInit | undefined) => Response
): Promise<{ result: Awaited<ReturnType<typeof callTool>>; seen: Seen[] }> {
  const fake = fakePlatform(ROUTES)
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
    (dryRun) => new Session({ token: "qm_tok_x", fetch, dryRun }),
    input
  )
  return { result, seen }
}

describe("dashboard share link tools", () => {
  it("leave no share operation untooled but embedding's, which the client doesn't have yet", () => {
    expect(Object.keys(UNTOOLED_OPERATIONS).filter((op) => op.includes("Share"))).toEqual([
      "getSharedEmbed",
      "updateDashboardShare"
    ])
  })

  it("share a dashboard and return its token once", async () => {
    const { result, seen } = await call(shareDashboard, { dashboardId: "dsh_1" })
    expect(result).toMatchObject({ ok: true, data: { token: "shr_token" } })
    expect(seen.at(-1)).toMatchObject({ method: "POST", url: { pathname: SHARE_PATH } })
  })

  it("plan a share on a dry run, creating nothing", async () => {
    const { result, seen } = await call(shareDashboard, { dashboardId: "dsh_1", dryRun: true })
    expect(result).toMatchObject({ ok: true, dryRun: true, action: { method: "POST" } })
    expect(seen.some((s) => s.method === "POST")).toBe(false)
  })

  it("read a dashboard's share link", async () => {
    const { result } = await call(getDashboardShare, { dashboardId: "dsh_1" })
    expect(result).toMatchObject({ ok: true, data: { dashboardId: "dsh_1" } })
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
      (init) =>
        openStream(
          ['event: device.state\ndata: {"deviceId":"dvc_1"}\n\n', "event: run\n\n", "event: x\n\n"],
          init?.signal
        )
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
      (init) => openStream(["event: a\n\n"], init?.signal)
    )
    expect(result).toEqual({ ok: true, data: [{ type: "a", data: null }] })
  })

  it("returns nothing from an empty body, with the default limit and timeout", async () => {
    const { result } = await call(
      streamSharedDashboardEvents,
      { token: "shr_token" },
      () => new Response(null, { status: 200 })
    )
    expect(result).toEqual({ ok: true, data: [] })
  })
})

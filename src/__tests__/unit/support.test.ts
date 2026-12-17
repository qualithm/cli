import { describe, expect, it } from "vitest"

import { callTool } from "../../mcp.ts"
import { type FetchAPI, RecentFailures, Session } from "../../platform.ts"
import {
  closeSupportTicket,
  getSupportTicket,
  listKnownProblems,
  listSupportTickets,
  openSupportTicket,
  replySupportTicket,
  subscribeKnownProblem,
  supportTools,
  ticketChannel,
  ticketDiagnostics,
  unsubscribeKnownProblem
} from "../../tools/support.ts"
import type { Tool } from "../../tools/tool.ts"
import { VERSION } from "../../version.ts"
import { fakePlatform } from "./fake-platform.ts"
import { SUPPORT_ROUTES } from "./support-fixtures.ts"

async function call(
  tool: Tool,
  input: unknown,
  options: { failures?: RecentFailures; userAgent?: string; fetch?: FetchAPI } = {}
): Promise<{
  result: Awaited<ReturnType<typeof callTool>>
  requests: { method: string; path: string; search: string; body?: unknown }[]
}> {
  const fake = fakePlatform(SUPPORT_ROUTES)
  const failures = options.failures ?? new RecentFailures()
  const result = await callTool(
    tool,
    (dryRun) =>
      new Session({
        token: "qm_tok_x",
        fetch: options.fetch ?? fake.fetch,
        dryRun,
        failures,
        ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent })
      }),
    input
  )
  return { result, requests: fake.requests }
}

describe("support tools", () => {
  it("serves one tool per support operation", () => {
    expect(supportTools.flatMap((t) => t.operations).sort()).toEqual([
      "addSupportTicketMessage",
      "closeSupportTicket",
      "getSupportTicket",
      "listKnownProblems",
      "listSupportTickets",
      "openSupportTicket",
      "subscribeKnownProblem",
      "unsubscribeKnownProblem"
    ])
  })

  it("opens a ticket with the failures this process saw attached", async () => {
    const failures = new RecentFailures()
    await failures.record(
      new Response(JSON.stringify({ code: "zone_closed", requestId: "req_body" }), {
        status: 503,
        headers: { "Request-Id": "req_1" }
      })
    )
    const { result, requests } = await call(
      openSupportTicket,
      {
        subject: "writes refused",
        message: "it fails",
        errorCodes: ["rate_limited"],
        firmwareVersion: "1.2.0"
      },
      { failures, userAgent: "qualithm-mcp/1.0.0" }
    )
    expect(result).toMatchObject({ ok: true, data: { ticket: { id: "tkt_1" }, joined: false } })
    expect(requests.at(-1)).toEqual({
      method: "POST",
      path: "/v1/teams/team_1/support/tickets",
      idempotencyKey: expect.any(String) as string,
      search: "",
      userAgent: "qualithm-mcp/1.0.0",
      body: {
        subject: "writes refused",
        message: "it fails",
        channel: "mcp",
        diagnostics: {
          errorCodes: ["rate_limited", "zone_closed"],
          requestIds: ["req_1"],
          sdkVersion: "qualithm-mcp/1.0.0",
          firmwareVersion: "1.2.0"
        }
      }
    })
  })

  it("shows the ticket and diagnostics it would send on a dry run", async () => {
    const { result, requests } = await call(openSupportTicket, {
      subject: "billing question",
      message: "which plan",
      category: "billing",
      severity: "question",
      requestIds: ["req_9"],
      sdkVersion: "device-sdk-py 0.4.0",
      attachRecent: false,
      dryRun: true
    })
    expect(result).toEqual({
      ok: true,
      dryRun: true,
      action: {
        method: "POST",
        path: "/v1/teams/team_1/support/tickets",
        body: {
          subject: "billing question",
          message: "which plan",
          category: "billing",
          severity: "question",
          channel: "api",
          diagnostics: { requestIds: ["req_9"], sdkVersion: "device-sdk-py 0.4.0" }
        }
      }
    })
    expect(requests.map((r) => r.method)).toEqual(["GET"])
  })

  it("lists tickets by status with paging", async () => {
    const { result, requests } = await call(listSupportTickets, { status: "open", limit: 5 })
    expect(result).toMatchObject({ ok: true, data: { items: [{ id: "tkt_1" }] } })
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/teams/team_1/support/tickets",
      search: "?status=open&limit=5"
    })
  })

  it("reads a ticket's thread", async () => {
    const { result } = await call(getSupportTicket, { ticketId: "tkt_1" })
    expect(result).toMatchObject({ ok: true, data: { messages: [{ body: "it fails" }] } })
  })

  it("replies to a ticket", async () => {
    const { result, requests } = await call(replySupportTicket, {
      ticketId: "tkt_1",
      message: "still failing"
    })
    expect(result).toMatchObject({ ok: true, data: { ticket: { id: "tkt_1" } } })
    expect(requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/v1/teams/team_1/support/tickets/tkt_1/messages",
      body: { message: "still failing" }
    })
  })

  it("closes a ticket", async () => {
    const { result } = await call(closeSupportTicket, { ticketId: "tkt_1" })
    expect(result).toMatchObject({ ok: true, data: { ticket: { status: "closed" } } })
  })

  it("looks up known problems by error code", async () => {
    const { result, requests } = await call(listKnownProblems, { errorCode: "zone_closed" })
    expect(result).toMatchObject({ ok: true, data: { items: [{ id: "kp_1" }] } })
    expect(requests).toMatchObject([
      { method: "GET", path: "/v1/known-problems", search: "?errorCode=zone_closed" }
    ])
  })

  it("refuses an error code that isn't snake_case", async () => {
    const { result, requests } = await call(listKnownProblems, { errorCode: "Zone Closed" })
    expect(result).toMatchObject({ ok: false, code: "usage" })
    expect(requests).toEqual([])
  })

  it("subscribes and unsubscribes the team", async () => {
    const subscribed = await call(subscribeKnownProblem, { knownProblemId: "kp_1" })
    expect(subscribed.result).toMatchObject({ ok: true, data: { knownProblemId: "kp_1" } })
    const unsubscribed = await call(unsubscribeKnownProblem, { knownProblemId: "kp_1" })
    expect(unsubscribed.result).toEqual({ ok: true })
    expect(unsubscribed.requests.at(-1)).toMatchObject({
      method: "DELETE",
      path: "/v1/teams/team_1/support/known-problems/kp_1/subscription"
    })
  })

  it("passes the API's refusal through with its code", async () => {
    const { result } = await call(getSupportTicket, { ticketId: "tkt_9" })
    expect(result).toEqual({ ok: false, code: "not_found", message: "not found" })
  })

  it("names an error response with no envelope by its status, and an unknown code as api", async () => {
    const fetch: FetchAPI = async () =>
      Promise.resolve(new Response("oops", { status: 500, headers: { "Request-Id": "req_x" } }))
    const { result } = await call(listKnownProblems, {}, { fetch })
    expect(result).toEqual({ ok: false, code: "api", message: "request failed with status 500" })
    const coded: FetchAPI = async () =>
      Promise.resolve(
        new Response(JSON.stringify({ code: "brand_new", message: "new failure" }), {
          status: 422
        })
      )
    expect((await call(listKnownProblems, {}, { fetch: coded })).result).toEqual({
      ok: false,
      code: "api",
      message: "new failure"
    })
  })

  it("reports a request that got no response", async () => {
    const fetch: FetchAPI = async () => Promise.reject(new Error("Connection Refused"))
    const { result } = await call(listKnownProblems, {}, { fetch })
    expect(result).toEqual({
      ok: false,
      code: "error",
      message: "request failed: connection refused"
    })
    const thrown: FetchAPI = async () =>
      Promise.reject(new Error("x")).catch(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- a non-Error rejection
        throw "down"
      })
    expect((await call(listKnownProblems, {}, { fetch: thrown })).result).toMatchObject({
      message: "request failed: down"
    })
  })
})

describe("open_support_ticket and recent failures", () => {
  it("puts each failure on one ticket only", async () => {
    const failures = new RecentFailures()
    await failures.record(new Response(JSON.stringify({ code: "not_found" }), { status: 404 }))
    const first = await call(openSupportTicket, { subject: "a", message: "a" }, { failures })
    expect(first.requests.at(-1)?.body).toMatchObject({
      diagnostics: { errorCodes: ["not_found"] }
    })
    const second = await call(openSupportTicket, { subject: "b", message: "b" }, { failures })
    expect(second.requests.at(-1)?.body).toMatchObject({ diagnostics: {} })
    expect(
      (second.requests.at(-1)?.body as { diagnostics: Record<string, unknown> }).diagnostics
    ).not.toHaveProperty("errorCodes")
  })

  it("keeps failures for the next ticket after a dry run, which shows them", async () => {
    const failures = new RecentFailures()
    await failures.record(new Response(JSON.stringify({ code: "conflict" }), { status: 409 }))
    const dry = await call(
      openSupportTicket,
      { subject: "a", message: "a", dryRun: true },
      { failures }
    )
    expect(dry.result).toMatchObject({
      action: { body: { diagnostics: { errorCodes: ["conflict"] } } }
    })
    expect(failures.recent().errorCodes).toEqual(["conflict"])
  })

  it("keeps failures it didn't attach", async () => {
    const failures = new RecentFailures()
    await failures.record(new Response(JSON.stringify({ code: "conflict" }), { status: 409 }))
    await call(openSupportTicket, { subject: "a", message: "a", attachRecent: false }, { failures })
    expect(failures.recent().errorCodes).toEqual(["conflict"])
  })

  it("does not record a failed open as a failure to report", async () => {
    const failures = new RecentFailures()
    const fake = fakePlatform({
      ...SUPPORT_ROUTES,
      "POST /v1/teams/team_1/support/tickets": {
        status: 429,
        body: { code: "rate_limited", message: "slow down" }
      }
    })
    const { result } = await call(
      openSupportTicket,
      { subject: "a", message: "a" },
      { failures, fetch: fake.fetch }
    )
    expect(result).toMatchObject({ ok: false, code: "rate_limited" })
    expect(failures.recent().errorCodes).toEqual([])
  })

  it("sends a fresh Idempotency-Key on each open and reply", async () => {
    const keys: (string | null)[] = []
    const fake = fakePlatform(SUPPORT_ROUTES)
    const fetch: FetchAPI = async (input, init) => {
      if ((init?.method ?? "GET") === "POST") {
        keys.push(new Headers(init?.headers).get("Idempotency-Key"))
      }
      return fake.fetch(input, init)
    }
    await call(openSupportTicket, { subject: "a", message: "a" }, { fetch })
    await call(replySupportTicket, { ticketId: "tkt_1", message: "b" }, { fetch })
    await call(listSupportTickets, {}, { fetch })
    expect(keys).toHaveLength(2)
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(keys[1]).toMatch(/^[0-9a-f-]{36}$/)
    expect(keys[0]).not.toBe(keys[1])
  })
})

describe("ticketChannel", () => {
  it("names the surface from the User-Agent", () => {
    const session = (userAgent?: string): Session =>
      new Session({ token: "qm_tok_x", ...(userAgent === undefined ? {} : { userAgent }) })
    expect(ticketChannel(session("qualithm-mcp/1.0.0"))).toBe("mcp")
    expect(ticketChannel(session("qualithm/1.0.0"))).toBe("cli")
    expect(ticketChannel(session())).toBe("api")
  })
})

describe("ticketDiagnostics", () => {
  it("defaults the SDK version to this CLI's and caps each list", async () => {
    const failures = new RecentFailures()
    for (let i = 0; i < 25; i++) {
      await failures.record(
        new Response(JSON.stringify({ code: `code_${String(i)}` }), {
          status: 400,
          headers: { "Request-Id": `req_${String(i)}` }
        })
      )
    }
    const { diagnostics } = ticketDiagnostics(new Session({ token: "qm_tok_x", failures }), {})
    expect(diagnostics.sdkVersion).toBe(`qualithm/${VERSION}`)
    expect(diagnostics.errorCodes).toHaveLength(20)
    expect(diagnostics.errorCodes?.[0]).toBe("code_24")
    expect(diagnostics.requestIds?.[0]).toBe("req_24")
  })
})

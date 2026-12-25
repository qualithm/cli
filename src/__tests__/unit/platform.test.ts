import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { TeamsApi } from "@qualithm/platform"
import { describe, expect, it } from "vitest"

import { LOG_IN_AGAIN } from "../../auth/oauth.ts"
import { CliError, DryRunError, failure } from "../../envelope.ts"
import {
  FAILURE_WINDOW_MS,
  failuresPath,
  fileFailureStore,
  isSupportPath,
  RecentFailures,
  recentFailures,
  Session,
  sessionFetch
} from "../../platform.ts"
import { triggerAutomation } from "../../tools/automations.ts"
import { getSharedDashboard } from "../../tools/dashboards.ts"
import { fakePlatform } from "./fake-platform.ts"

describe("sessionFetch", () => {
  it("sends reads with the User-Agent, even on a dry run", async () => {
    const { fetch, requests } = fakePlatform()
    const wrapped = sessionFetch(fetch, { dryRun: true, userAgent: "qualithm/test" })
    const res = await wrapped("https://api.example.com/v1/teams")
    expect(res.status).toBe(200)
    expect(requests).toEqual([
      { method: "GET", path: "/v1/teams", search: "", userAgent: "qualithm/test" }
    ])
  })

  it("refuses a mutation on a dry run, carrying its method, path and body", async () => {
    const { fetch, requests } = fakePlatform()
    const wrapped = sessionFetch(fetch, { dryRun: true })
    const sent = wrapped(new URL("https://api.example.com/v1/devices?x=1"), {
      method: "post",
      body: JSON.stringify({ name: "lab" })
    })
    await expect(sent).rejects.toEqual(
      new DryRunError({ method: "POST", path: "/v1/devices?x=1", body: { name: "lab" } })
    )
    expect(requests).toEqual([])
  })

  it("keeps a body that isn't JSON as text, and omits a missing one", async () => {
    const wrapped = sessionFetch(fakePlatform().fetch, { dryRun: true })
    const request = new Request("https://api.example.com/v1/x")
    await expect(wrapped(request, { method: "PUT", body: "raw" })).rejects.toMatchObject({
      action: { method: "PUT", path: "/v1/x", body: "raw" }
    })
    await expect(wrapped(request, { method: "DELETE", body: "" })).rejects.toMatchObject({
      action: { method: "DELETE", path: "/v1/x" }
    })
  })

  it("sends mutations when not a dry run", async () => {
    const { fetch, requests } = fakePlatform()
    await sessionFetch(fetch, {})("https://api.example.com/v1/teams/team_1/api-tokens/tok_1", {
      method: "DELETE"
    })
    expect(requests[0]).toMatchObject({ method: "DELETE", userAgent: null })
  })
})

describe("Session.baseUrl", () => {
  it("strips every trailing slash from the configured URL", () => {
    const session = new Session({ token: "qm_tok_x", baseUrl: "http://localhost:3000///" })
    expect(session.baseUrl).toBe("http://localhost:3000")
  })
})

describe("a malformed token", () => {
  const malformed = ["sec_ret\nx", "sec_ret\0x", "sec_ret\u20ac"]

  async function refused(
    token: string,
    run: () => Promise<unknown>,
    expected = { ok: false, code: "usage", message: "token malformed: copy it again" }
  ): Promise<void> {
    const result = failure(
      await run().then(
        () => undefined,
        (error: unknown) => error
      )
    )
    expect(result).toEqual(expected)
    expect(JSON.stringify(result)).not.toContain(token.slice(0, 7))
  }

  it("is refused before a request is sent, without being quoted", async () => {
    for (const token of malformed) {
      const { fetch, requests } = fakePlatform()
      const base = { fetch, team: "team_1" }
      const session = new Session({ ...base, token: "qm_tok_x" })
      await refused(
        token,
        async () => new Session({ ...base, token }).client.api(TeamsApi).listTeams(),
        { ok: false, code: "usage", message: "api token malformed: copy it again" }
      )
      await refused(token, async () => triggerAutomation.run(session, { secret: token }))
      await refused(token, async () => getSharedDashboard.run(session, { token }))
      const credential = { accessToken: async () => Promise.resolve(token) }
      await refused(
        token,
        async () => new Session({ ...base, credential }).client.api(TeamsApi).listTeams(),
        { ok: false, code: "auth", message: LOG_IN_AGAIN }
      )
      expect(requests).toEqual([])
    }
  })

  it("is sent without the line break around it", async () => {
    const seen: (string | null)[] = []
    const send = sessionFetch(async (_input, init) => {
      seen.push(new Headers(init?.headers).get("Authorization"))
      return Promise.resolve(new Response(null, { status: 204 }))
    }, {})
    const url = "https://api.example.com/v1/teams"
    await send(url, { headers: { Authorization: "Bearer qm_tok_x\r\n" } })
    await send(url, { headers: [["authorization", "Bearer qm_tok_x"]] })
    await send(url, { headers: new Headers({ Authorization: "Bearer qm_tok_x" }) })
    const map = new Map([["Authorization", "Bearer qm_tok_x"]])
    await send(url, { headers: map as unknown as Record<string, string> })
    expect(seen).toEqual(Array(4).fill("Bearer qm_tok_x"))
  })
})

describe("a stored sign-in", () => {
  it("authorizes a call, unless the call brings its own token", async () => {
    const sent: (string | null)[] = []
    const session = new Session({
      credential: { accessToken: async () => Promise.resolve("sess_x") },
      fetch: async (_input, init) => {
        sent.push(new Headers(init?.headers).get("Authorization"))
        return Promise.resolve(Response.json({ data: { id: "run_1", items: [] } }))
      }
    })
    await session.client.api(TeamsApi).listTeams()
    await triggerAutomation.run(session, { secret: "trg_x" })
    await getSharedDashboard.run(session, { token: "shr_x" }).catch(() => undefined)
    expect(sent.slice(0, 3)).toEqual(["Bearer sess_x", "Bearer trg_x", "Share shr_x"])
  })
})

describe("Session.teamId", () => {
  it("uses the configured team without asking the API", async () => {
    const { fetch, requests } = fakePlatform()
    const session = new Session({ token: "qm_tok_x", team: "team_9", fetch })
    expect(await session.teamId()).toBe("team_9")
    expect(requests).toEqual([])
  })

  it("asks the API once for the token's only team", async () => {
    const { fetch, requests } = fakePlatform()
    const session = new Session({ token: "qm_tok_x", team: "", fetch })
    expect(await session.teamId()).toBe("team_1")
    expect(await session.teamId()).toBe("team_1")
    expect(requests).toHaveLength(1)
  })

  it.each([
    ["no team", []],
    ["two teams", [{ id: "a" }, { id: "b" }]]
  ])("refuses when the credential has %s", async (_label, items) => {
    const { fetch } = fakePlatform({
      "GET /v1/teams": { status: 200, body: { data: { items, current: 1, last: 1 } } }
    })
    const session = new Session({ token: "qm_tok_x", fetch })
    await expect(session.teamId()).rejects.toBeInstanceOf(CliError)
  })
})

describe("RecentFailures", () => {
  it("notes each failed response's code and request ID, newest first", async () => {
    const failures = new RecentFailures()
    const replies = [
      new Response(JSON.stringify({ code: "zone_closed" }), {
        status: 503,
        headers: { "Request-Id": "req_1" }
      }),
      new Response(JSON.stringify({ code: "rate_limited", requestId: "req_2" }), { status: 429 }),
      new Response(JSON.stringify({ code: "zone_closed", requestId: "x".repeat(201) }), {
        status: 503
      }),
      new Response("not json", { status: 502 }),
      new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "Request-Id": "ok" } })
    ]
    const wrapped = sessionFetch(async () => Promise.resolve(replies.shift()!), {
      failures
    })
    for (let i = 0; i < 5; i++) {
      await wrapped("https://api.example.com/v1/teams")
    }
    expect(failures.recent()).toMatchObject({
      errorCodes: ["zone_closed", "rate_limited"],
      requestIds: ["req_2", "req_1"]
    })
  })

  it("leaves out failures of support calls, whose own errors say nothing about the problem", async () => {
    const failures = new RecentFailures()
    const wrapped = sessionFetch(
      async () =>
        Promise.resolve(new Response(JSON.stringify({ code: "rate_limited" }), { status: 429 })),
      { failures }
    )
    await wrapped("https://api.example.com/v1/teams/team_1/support/tickets", { method: "POST" })
    await wrapped("https://api.example.com/v1/known-problems?errorCode=x")
    expect(failures.recent()).toMatchObject({ errorCodes: [], requestIds: [] })
    expect(isSupportPath("/v1/teams/team_1/devices")).toBe(false)
  })

  it("drops failures older than the window, and forgets those a ticket carried", async () => {
    const clock = { now: 1_000_000 }
    const failures = new RecentFailures({ now: () => clock.now })
    const fail = (code: string): Response => new Response(JSON.stringify({ code }), { status: 404 })
    await failures.record(fail("not_found"))
    clock.now += FAILURE_WINDOW_MS
    expect(failures.recent().errorCodes).toEqual([])
    await failures.record(fail("conflict"))
    const snapshot = failures.recent()
    expect(snapshot.errorCodes).toEqual(["conflict"])
    clock.now += 1
    await failures.record(fail("forbidden"))
    failures.clear(snapshot.at)
    expect(failures.recent().errorCodes).toEqual(["forbidden"])
  })

  it("keeps failures in a file between processes, without bodies", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "failures-")), "nested", "failures.json")
    const first = new RecentFailures({ store: fileFailureStore(path) })
    await first.record(
      new Response(JSON.stringify({ code: "zone_closed", message: "secret body" }), {
        status: 503,
        headers: { "Request-Id": "req_1" }
      })
    )
    expect(readFileSync(path, "utf8")).not.toContain("secret")
    const second = new RecentFailures({ store: fileFailureStore(path) })
    expect(second.recent()).toMatchObject({ errorCodes: ["zone_closed"], requestIds: ["req_1"] })
  })

  it("reads a missing or damaged file as no failures, and skips damaged entries", () => {
    const dir = mkdtempSync(join(tmpdir(), "failures-"))
    expect(fileFailureStore(join(dir, "none.json")).load()).toEqual([])
    const damaged = join(dir, "damaged.json")
    writeFileSync(damaged, "{")
    expect(fileFailureStore(damaged).load()).toEqual([])
    writeFileSync(damaged, "{}")
    expect(fileFailureStore(damaged).load()).toEqual([])
    writeFileSync(damaged, JSON.stringify([null, { at: "x" }, { at: 5, code: 7 }]))
    expect(fileFailureStore(damaged).load()).toEqual([{ at: 5 }])
  })

  it("never fails a command when the file can't be written", () => {
    const dir = mkdtempSync(join(tmpdir(), "failures-"))
    const blocker = join(dir, "file")
    writeFileSync(blocker, "")
    expect(() => {
      fileFailureStore(join(blocker, "failures.json")).save([{ at: 1 }])
    }).not.toThrow()
    expect(failuresPath("/home/x")).toBe("/home/x/.qualithm/failures.json")
  })

  it("is shared by sessions that name none", () => {
    expect(new Session({ token: "qm_tok_x" }).failures).toBe(recentFailures)
  })
})

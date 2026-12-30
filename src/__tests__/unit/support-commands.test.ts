import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import { fileFailureStore, RecentFailures } from "../../platform.ts"
import { capture } from "./fake-platform.ts"
import { KNOWN, SUPPORT_ROUTES, THREAD, TICKET } from "./support-fixtures.ts"

describe("qualithm support", () => {
  it("keeps failures in the CLI's file by default, writing nothing for a success", async () => {
    const c = capture({}, SUPPORT_ROUTES)
    delete c.io.failures
    expect(await run(["support", "list"], c.io)).toBe(0)
    expect(await run(["support", "list"], c.io)).toBe(0)
  })

  it("attaches a failure from an earlier command, kept in a file between runs", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "failures-")), "failures.json")
    const fresh = (): RecentFailures => new RecentFailures({ store: fileFailureStore(path) })
    const earlier = capture({ failures: fresh() }, SUPPORT_ROUTES)
    expect(await run(["device", "get", "dev_9"], earlier.io)).toBe(4)
    const later = capture({ failures: fresh() }, SUPPORT_ROUTES)
    expect(await run(["support", "open", "--subject", "s", "--message", "m"], later.io)).toBe(0)
    expect(later.requests.at(-1)?.body).toMatchObject({
      diagnostics: { errorCodes: ["not_found"] }
    })
    expect(fresh().recent().errorCodes).toEqual([])
  })

  it("opens a ticket from the CLI channel with the given diagnostics", async () => {
    const c = capture({}, SUPPORT_ROUTES)
    const code = await run(
      [
        "support",
        "open",
        "--subject",
        "writes refused",
        "--message",
        "it fails",
        "--category",
        "outage",
        "--error-code",
        "zone_closed, rate_limited",
        "--request-id",
        "req_1",
        "--sdk-version",
        "device-sdk-py 0.4.0",
        "--firmware-version",
        "1.2.0",
        "--no-recent"
      ],
      c.io
    )
    expect(code).toBe(0)
    expect(c.out()).toBe(
      'ticket tkt_1 opened, severity production_down\n\nOpen it:      https://app.qualithm.com/support/tkt_1\nReply to it:  qualithm support reply tkt_1 --message "..."\n'
    )
    expect(c.requests.at(-1)?.body).toEqual({
      subject: "writes refused",
      message: "it fails",
      category: "outage",
      channel: "cli",
      diagnostics: {
        errorCodes: ["zone_closed", "rate_limited"],
        requestIds: ["req_1"],
        sdkVersion: "device-sdk-py 0.4.0",
        firmwareVersion: "1.2.0"
      }
    })
  })

  it("says when the ticket joined an open one as a +1", async () => {
    const c = capture(
      {},
      {
        ...SUPPORT_ROUTES,
        "POST /v1/teams/team_1/support/tickets": {
          status: 201,
          body: { data: { ticket: TICKET, joined: true } }
        }
      }
    )
    expect(await run(["support", "open", "--subject", "s", "--message", "m"], c.io)).toBe(0)
    expect(c.out()).toBe(
      'ticket tkt_1 already reports this failure: your message joined it as a +1\n\nOpen it:      https://app.qualithm.com/support/tkt_1\nReply to it:  qualithm support reply tkt_1 --message "..."\n'
    )
  })

  it("prints what it would send on a dry run", async () => {
    const c = capture({}, SUPPORT_ROUTES)
    const args = ["support", "open", "--subject", "s", "--message", "m", "--dry-run", "--json"]
    expect(await run(args, c.io)).toBe(0)
    expect(JSON.parse(c.out())).toMatchObject({
      ok: true,
      dryRun: true,
      action: {
        body: {
          channel: "cli",
          diagnostics: { sdkVersion: expect.stringMatching(/^qualithm\//) as unknown }
        }
      }
    })
  })

  it("asks for the subject and message", async () => {
    const c = capture({}, SUPPORT_ROUTES)
    expect(await run(["support", "open", "--message", "m"], c.io)).toBe(2)
    expect(c.err()).toBe("qualithm: --subject is required\n")
  })

  it("lists tickets", async () => {
    const c = capture({}, SUPPORT_ROUTES)
    expect(await run(["support", "list", "--status", "open", "--limit", "5"], c.io)).toBe(0)
    expect(c.out()).toContain("tkt_1  open    production_down  technical")
  })

  it("shows a ticket's thread and replies to it", async () => {
    const c = capture({}, SUPPORT_ROUTES)
    expect(await run(["support", "show", "tkt_1"], c.io)).toBe(0)
    expect(c.out()).toBe(
      'ticket tkt_1: writes refused\nstatus open, severity production_down, category technical, plan pro\n\n2026-11-01T00:00:00.000Z customer\nit fails\n\nOpen it:      https://app.qualithm.com/support/tkt_1\nReply to it:  qualithm support reply tkt_1 --message "..."\n'
    )
    const r = capture(
      {},
      {
        ...SUPPORT_ROUTES,
        "POST /v1/teams/team_1/support/tickets/tkt_1/messages": {
          status: 201,
          body: { data: { ...THREAD, ticket: { ...TICKET, knownProblemId: "kp_1" } } }
        }
      }
    )
    expect(await run(["support", "reply", "tkt_1", "--message", "more"], r.io)).toBe(0)
    expect(r.out()).toContain("known problem kp_1\n")
  })

  it("closes a ticket", async () => {
    const c = capture({}, SUPPORT_ROUTES)
    expect(await run(["support", "close", "tkt_1"], c.io)).toBe(0)
    expect(c.out()).toBe("ticket tkt_1 closed\n")
  })

  it("looks up a known problem and offers the +1", async () => {
    const c = capture({}, SUPPORT_ROUTES)
    expect(await run(["support", "known", "zone_closed"], c.io)).toBe(0)
    expect(c.out()).toContain("kp_1  open    zone_closed  writes refused in de-fra-a\n")
    expect(c.out()).toContain("kp_1 workaround: retry after a minute\n")
    expect(c.out()).toContain("qualithm support subscribe kp_1\n")
    expect(c.requests.at(-1)?.search).toBe("?errorCode=zone_closed")
  })

  it("lists resolved known problems without the +1", async () => {
    const c = capture(
      {},
      {
        ...SUPPORT_ROUTES,
        "GET /v1/known-problems": {
          status: 200,
          body: {
            data: {
              items: [{ ...KNOWN, status: "resolved", workaround: null, errorCodes: [] }],
              nextCursor: null
            }
          }
        }
      }
    )
    expect(await run(["support", "known", "--status", "resolved"], c.io)).toBe(0)
    expect(c.out()).toBe(
      "ID    STATUS    ERROR CODES  TITLE\nkp_1  resolved  -            writes refused in de-fra-a\n"
    )
  })

  it("points to a ticket when no known problem matches", async () => {
    const routes = {
      ...SUPPORT_ROUTES,
      "GET /v1/known-problems": { status: 200, body: { data: { items: [], nextCursor: null } } }
    }
    const c = capture({}, routes)
    expect(await run(["support", "known", "zone_closed"], c.io)).toBe(0)
    expect(c.out()).toBe(
      "no known problem explains zone_closed: open a ticket with qualithm support open --error-code zone_closed\n"
    )
    const all = capture({}, routes)
    expect(await run(["support", "known"], all.io)).toBe(0)
    expect(all.out()).toBe("no known problems\n")
  })

  it("subscribes and unsubscribes", async () => {
    const c = capture({}, SUPPORT_ROUTES)
    expect(await run(["support", "subscribe", "kp_1"], c.io)).toBe(0)
    expect(await run(["support", "unsubscribe", "kp_1"], c.io)).toBe(0)
    expect(c.out()).toBe(
      "subscribed to kp_1: you get an email when the fix is deployed\nunsubscribed from kp_1\n"
    )
  })
})

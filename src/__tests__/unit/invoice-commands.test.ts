import { describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import { capture, DEFAULT_ROUTES } from "./fake-platform.ts"

const ROUTES = {
  ...DEFAULT_ROUTES,
  "POST /v1/teams/team_1/invoices/inv_1/document": {
    status: 200,
    body: { data: { status: "ready", url: "https://pay.example/inv_1.pdf" } }
  },
  "POST /v1/teams/team_1/invoices/inv_2/document": {
    status: 202,
    body: { data: { status: "generating", url: null } }
  }
}

describe("qualithm invoice document", () => {
  it("prints a ready invoice's link", async () => {
    const c = capture({}, ROUTES)

    expect(await run(["invoice", "document", "inv_1"], c.io)).toBe(0)
    expect(c.out()).toBe("https://pay.example/inv_1.pdf\n")
  })

  it("says to ask again while the document is generating", async () => {
    const c = capture({}, ROUTES)

    expect(await run(["invoices", "document", "inv_2"], c.io)).toBe(0)
    expect(c.out()).toBe("the invoice document is generating: ask again in a few seconds\n")
  })

  it("asks for the invoice id", async () => {
    const c = capture({}, ROUTES)

    expect(await run(["invoice", "document"], c.io)).toBe(2)
  })
})

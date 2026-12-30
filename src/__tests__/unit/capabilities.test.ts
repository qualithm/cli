import { describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import { callTool } from "../../mcp.ts"
import { Session } from "../../platform.ts"
import { updateCapability } from "../../tools/workspace.ts"
import { capture, DEFAULT_ROUTES, fakePlatform } from "./fake-platform.ts"

const CAPABILITY = {
  id: "cap_1",
  deviceId: "dev_1",
  key: "power",
  type: "onoff",
  name: "Main power",
  tags: ["lab"]
}

const ROUTES = {
  ...DEFAULT_ROUTES,
  "PATCH /v1/teams/team_1/capabilities/cap_1": { status: 200, body: { data: CAPABILITY } }
}

const session = (dryRun = false): Session =>
  new Session({ token: "qm_tok_x", fetch: fakePlatform(ROUTES).fetch, dryRun })

describe("update_capability", () => {
  it("renames and retags a capability, returning it", async () => {
    const { fetch, requests } = fakePlatform(ROUTES)
    const result = await callTool(
      updateCapability,
      () => new Session({ token: "qm_tok_x", fetch }),
      { capabilityId: "cap_1", name: "Main power", tags: ["lab"] }
    )
    expect(result).toMatchObject({ ok: true, data: { id: "cap_1", name: "Main power" } })
    expect(requests.at(-1)).toMatchObject({
      method: "PATCH",
      path: "/v1/teams/team_1/capabilities/cap_1",
      body: { name: "Main power", tags: ["lab"] }
    })
  })

  it("plans the change on a dry run without sending it", async () => {
    const { fetch, requests } = fakePlatform(ROUTES)
    const result = await callTool(
      updateCapability,
      (dryRun) => new Session({ token: "qm_tok_x", fetch, dryRun }),
      { capabilityId: "cap_1", tags: [], dryRun: true }
    )
    expect(result).toMatchObject({ ok: true, dryRun: true })
    expect(requests.some((r) => r.method === "PATCH")).toBe(false)
  })

  it("refuses an update that changes nothing", async () => {
    expect(await callTool(updateCapability, session, { capabilityId: "cap_1" })).toEqual({
      ok: false,
      code: "usage",
      message: "set name or tags"
    })
  })
})

describe("qualithm capability update", () => {
  it("renames and retags from flags", async () => {
    const c = capture({}, ROUTES)
    const args = ["capability", "update", "cap_1", "--name", "Main power", "--tags", "lab, roof"]
    expect(await run(args, c.io)).toBe(0)
    expect(c.out()).toBe("capability cap_1 updated\n")
    expect(c.requests.at(-1)).toMatchObject({
      method: "PATCH",
      body: { name: "Main power", tags: ["lab", "roof"] }
    })
  })

  it("clears the name and the tags", async () => {
    const c = capture({}, ROUTES)
    const args = ["capabilities", "patch", "cap_1", "--clear-name", "--clear-tags"]
    expect(await run(args, c.io)).toBe(0)
    expect(c.requests.at(-1)?.body).toEqual({ name: null, tags: [] })
  })

  it("prints the request on a dry run", async () => {
    const c = capture({}, ROUTES)
    expect(await run(["capability", "update", "cap_1", "--tags", "lab", "--dry-run"], c.io)).toBe(0)
    expect(c.out()).toBe(
      'Nothing was changed. This would:\n\n  PATCH /v1/teams/team_1/capabilities/cap_1\n  body: {"tags":["lab"]}\n'
    )
    expect(c.requests.some((r) => r.method === "PATCH")).toBe(false)
  })

  it.each([
    [
      ["capability", "update", "cap_1"],
      "qualithm: set --name, --clear-name, --tags or --clear-tags\n"
    ],
    [
      ["capability", "update", "cap_1", "--name", "x", "--clear-name"],
      "qualithm: --name and --clear-name can't be used together\n"
    ],
    [
      ["capability", "update", "cap_1", "--tags", "x", "--clear-tags"],
      "qualithm: --tags and --clear-tags can't be used together\n"
    ],
    [["capability", "update"], "qualithm: capability id is required\n"]
  ])("refuses %j", async (args, message) => {
    const c = capture({}, ROUTES)
    expect(await run(args, c.io)).toBe(2)
    expect(c.err()).toBe(message)
  })
})

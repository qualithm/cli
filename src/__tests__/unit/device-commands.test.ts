import { describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import { callTool } from "../../mcp.ts"
import { Session } from "../../platform.ts"
import {
  deviceCommandTools,
  getDeviceCapabilities,
  getDeviceCommand,
  listDeviceCommands,
  sendDeviceCommand
} from "../../tools/device-commands.ts"
import { capture, DEFAULT_ROUTES, fakePlatform } from "./fake-platform.ts"

const COMMAND = {
  id: "cmd_1",
  capability: "power",
  status: "pending",
  createdAt: "2026-10-01T00:00:00.000Z"
}

const SENT = {
  id: "cmd_1",
  deviceId: "dev_1",
  source: "api",
  topic: "power",
  status: "failed",
  lastError: "device refused the command",
  enqueuedAt: "2026-10-01T00:00:00.000Z",
  settledAt: "2026-10-01T00:00:05.000Z"
}

const CAPABILITY = {
  id: "cap_1",
  deviceId: "dev_1",
  key: "power",
  type: "onoff",
  config: {},
  name: null,
  tags: []
}

const ROUTES = {
  ...DEFAULT_ROUTES,
  "GET /v1/teams/team_1/devices/dev_1/commands": {
    status: 200,
    body: { data: { items: [COMMAND], current: 1, last: 1, total: 1, limit: 20 } }
  },
  "GET /v1/teams/team_1/devices/dev_1/commands/cmd_1": { status: 200, body: { data: SENT } },
  "POST /v1/teams/team_1/devices/dev_1/commands": {
    status: 202,
    body: { data: { id: "cmd_1", duplicate: false } }
  },
  "GET /v1/teams/team_1/devices/dev_1/capabilities": {
    status: 200,
    body: { data: { items: [CAPABILITY], current: 1, last: 1, total: 1, limit: 20 } }
  }
}

function platform(): ReturnType<typeof fakePlatform> & {
  newSession: (dryRun: boolean) => Session
} {
  const fake = fakePlatform(ROUTES)
  return {
    ...fake,
    newSession: (dryRun) => new Session({ token: "qm_tok_x", fetch: fake.fetch, dryRun })
  }
}

describe("device command tools", () => {
  it("registers in Go order", () => {
    expect(deviceCommandTools.map((t) => t.name)).toEqual([
      "list_device_commands",
      "get_device_command",
      "send_device_command",
      "get_device_capabilities"
    ])
  })

  it("lists a device's commands", async () => {
    const { newSession, requests } = platform()
    const result = await callTool(listDeviceCommands, newSession, { deviceId: "dev_1", limit: 5 })
    expect(result).toMatchObject({ ok: true, data: { items: [{ id: "cmd_1" }] } })
    expect(requests.at(-1)).toMatchObject({
      method: "GET",
      path: "/v1/teams/team_1/devices/dev_1/commands"
    })
  })

  it("fetches one command with its outcome", async () => {
    const { newSession, requests } = platform()
    const result = await callTool(getDeviceCommand, newSession, {
      deviceId: "dev_1",
      commandId: "cmd_1"
    })
    expect(result).toMatchObject({
      ok: true,
      data: { id: "cmd_1", status: "failed", lastError: "device refused the command" }
    })
    expect(requests.at(-1)).toMatchObject({
      method: "GET",
      path: "/v1/teams/team_1/devices/dev_1/commands/cmd_1"
    })
    expect(getDeviceCommand.mutating).toBe(false)
  })

  it("rejects a command fetch without a command id", async () => {
    const { newSession, requests } = platform()
    const result = await callTool(getDeviceCommand, newSession, { deviceId: "dev_1" })
    expect(result).toMatchObject({ ok: false, code: "usage" })
    expect(requests).toEqual([])
  })

  it("points a sent command at the tool that reads its outcome", () => {
    expect(sendDeviceCommand.description).toContain("get_device_command")
  })

  it("sends a command with its value", async () => {
    const { newSession, requests } = platform()
    const result = await callTool(sendDeviceCommand, newSession, {
      deviceId: "dev_1",
      capability: "level",
      value: { level: 3 },
      dedupKey: "k1"
    })
    expect(result).toEqual({ ok: true, data: { id: "cmd_1", duplicate: false } })
    expect(requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/v1/teams/team_1/devices/dev_1/commands",
      body: { capability: "level", value: { level: 3 }, dedupKey: "k1" }
    })
  })

  it("sends a trigger command without a value", async () => {
    const { newSession, requests } = platform()
    await callTool(sendDeviceCommand, newSession, {
      deviceId: "dev_1",
      capability: "reboot",
      dedupKey: "k2"
    })
    expect(requests.at(-1)?.body).toEqual({ capability: "reboot", dedupKey: "k2" })
  })

  it("plans a command on a dry run without sending it", async () => {
    const { newSession, requests } = platform()
    const result = await callTool(sendDeviceCommand, newSession, {
      deviceId: "dev_1",
      capability: "power",
      value: true,
      dedupKey: "k3",
      dryRun: true
    })
    expect(result).toEqual({
      ok: true,
      dryRun: true,
      action: {
        method: "POST",
        path: "/v1/teams/team_1/devices/dev_1/commands",
        body: { capability: "power", value: true, dedupKey: "k3" }
      }
    })
    expect(requests.map((r) => r.method)).toEqual(["GET"])
  })

  it("rejects a command without a dedupKey", async () => {
    const { newSession, requests } = platform()
    const result = await callTool(sendDeviceCommand, newSession, {
      deviceId: "dev_1",
      capability: "power"
    })
    expect(result).toMatchObject({ ok: false, code: "usage" })
    expect(requests).toEqual([])
  })

  it("lists a device's capabilities", async () => {
    const { newSession, requests } = platform()
    const result = await callTool(getDeviceCapabilities, newSession, { deviceId: "dev_1" })
    expect(result).toMatchObject({ ok: true, data: { items: [{ key: "power", type: "onoff" }] } })
    expect(requests.at(-1)?.path).toBe("/v1/teams/team_1/devices/dev_1/capabilities")
  })
})

describe("qualithm device command", () => {
  it("prints one command's outcome", async () => {
    const c = capture({}, ROUTES)

    expect(await run(["device", "command", "dev_1", "cmd_1"], c.io)).toBe(0)

    const out = c.out()
    expect(out).toMatch(/^id\s+cmd_1\n/)
    expect(out).toMatch(/outcome\s+failed\n/)
    expect(out).toMatch(/lastError\s+device refused the command\n/)
    expect(out).toMatch(/expiresAt\s+-\n/)
    expect(out).toMatch(/settledAt\s+2026-10-01T00:00:05.000Z\n/)
  })

  it("returns the same data as get_device_command with --json", async () => {
    const c = capture({}, ROUTES)
    expect(await run(["devices", "command", "dev_1", "cmd_1", "--json"], c.io)).toBe(0)

    const { newSession } = platform()
    const tool = await callTool(getDeviceCommand, newSession, {
      deviceId: "dev_1",
      commandId: "cmd_1"
    })
    expect(JSON.parse(c.out())).toEqual(JSON.parse(JSON.stringify(tool)))
  })

  it("asks for the command id", async () => {
    const c = capture({}, ROUTES)

    expect(await run(["device", "command", "dev_1"], c.io)).toBe(2)
    expect(c.err()).toContain("command id is required")
  })
})

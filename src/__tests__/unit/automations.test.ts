import { describe, expect, it } from "vitest"

import { callTool } from "../../mcp.ts"
import { type FetchAPI, Session } from "../../platform.ts"
import {
  automationTools,
  createAutomation,
  createAutomationTriggerSecret,
  deleteAutomation,
  getAutomation,
  getAutomationRun,
  listAutomationRuns,
  listAutomations,
  listAutomationTemplates,
  redeliverWebhook,
  runAutomation,
  testAutomation,
  triggerAutomation,
  updateAutomation
} from "../../tools/automations.ts"
import type { Tool } from "../../tools/tool.ts"
import { DEFAULT_ROUTES, fakePlatform } from "./fake-platform.ts"

const PAYLOAD = {
  trigger: { type: "schedule", config: { cron: "0 * * * *" } },
  chain: [{ kind: "action", type: "notify", config: { channel: "email" } }]
}

const AUTOMATION = {
  id: "auto_1",
  teamId: "team_1",
  scopeId: null,
  name: "hourly",
  enabled: true,
  payload: PAYLOAD,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z"
}

const RUN = {
  id: "run_1",
  automationId: "auto_1",
  triggerType: "manual",
  status: "queued",
  steps: [],
  lastError: null,
  triggeredAt: "2026-10-01T00:00:00.000Z",
  executedAt: null
}

const DECISIONS = [
  {
    key: "channel",
    label: "Channel",
    value: "push",
    source: "automation",
    docsUrl: "https://docs.qualithm.com/notifications"
  }
]

const FIRED = { ...RUN, id: "run_2", status: "succeeded", decisions: DECISIONS }

const WEBHOOK_STEP = {
  index: 1,
  kind: "action",
  type: "outbound-webhook",
  outcome: "failed",
  error: "endpoint answered 503"
}

const FAILED = {
  ...RUN,
  id: "run_3",
  status: "failed",
  steps: [{ index: 0, kind: "condition", outcome: "passed" }, WEBHOOK_STEP],
  lastError: "endpoint answered 503",
  executedAt: "2026-10-01T00:00:01.000Z"
}

const TEMPLATE = {
  id: "tpl_1",
  version: 1,
  name: "alert",
  description: "alert on a threshold",
  trigger: "telemetry",
  slots: []
}

const TEST = {
  matched: false,
  reason: "trigger_not_matched",
  device: { id: "dev_1", scopeId: "spc_1", online: true, lastSeenAt: "2026-10-01T00:00:00.000Z" },
  reading: { source: "latest", metrics: { temp: 21 }, seenAt: "2026-10-01T00:00:00.000Z" },
  trigger: { type: "telemetry", matched: false },
  compared: [{ index: 0, metric: "temp", op: "gt", expected: 30, actual: 21, passed: false }],
  steps: [],
  actions: [],
  decisions: DECISIONS
}

const TEAM_TEMPLATE = {
  ...TEMPLATE,
  needs: ["reading"],
  usable: true,
  devices: ["dev_1"]
}

const page = (items: unknown[]): { data: Record<string, unknown> } => ({
  data: { items, current: 1, last: 1, total: items.length, limit: 20 }
})

const ROUTES = {
  ...DEFAULT_ROUTES,
  "GET /v1/teams/team_1/automations": { status: 200, body: page([AUTOMATION]) },
  "POST /v1/teams/team_1/automations": { status: 201, body: { data: AUTOMATION } },
  "GET /v1/teams/team_1/automations/auto_1": { status: 200, body: { data: AUTOMATION } },
  "PATCH /v1/teams/team_1/automations/auto_1": { status: 200, body: { data: AUTOMATION } },
  "DELETE /v1/teams/team_1/automations/auto_1": { status: 204 },
  "POST /v1/teams/team_1/automations/auto_1/runs": { status: 202, body: { data: { id: "run_1" } } },
  "GET /v1/teams/team_1/automations/auto_1/runs": { status: 200, body: page([RUN, FIRED]) },
  "GET /v1/teams/team_1/automations/auto_1/runs/run_3": { status: 200, body: { data: FAILED } },
  "POST /v1/teams/team_1/automations/auto_1/runs/run_3/webhook-deliveries": {
    status: 202,
    body: { data: { ...WEBHOOK_STEP, outcome: "pending", error: undefined } }
  },
  "GET /v1/teams/team_1/automation-templates": { status: 200, body: { data: [TEAM_TEMPLATE] } },
  "GET /v1/teams/team_1/devices/dev_1/automation-templates": {
    status: 200,
    body: { data: [TEMPLATE] }
  },
  "POST /v1/teams/team_1/automations/auto_1/test": { status: 200, body: { data: TEST } },
  "POST /v1/teams/team_1/automations/test": { status: 200, body: { data: TEST } },
  "POST /v1/automations/trigger": { status: 202, body: { data: { id: "run_2" } } },
  "POST /v1/teams/team_1/automations/auto_1/trigger-secret": {
    status: 201,
    body: { data: { url: "https://api.qualithm.com/v1/automations/trigger", secret: "qma_s" } }
  }
}

type Call = {
  result: Awaited<ReturnType<typeof callTool>>
  requests: ReturnType<typeof fakePlatform>["requests"]
  auth: (string | null)[]
}

async function call(tool: Tool, input: unknown): Promise<Call> {
  const platform = fakePlatform(ROUTES)
  const auth: (string | null)[] = []
  const fetch: FetchAPI = async (url, init) => {
    auth.push(new Headers(init?.headers).get("Authorization"))
    return platform.fetch(url, init)
  }
  const result = await callTool(
    tool,
    (dryRun) => new Session({ token: "qm_tok_x", fetch, dryRun }),
    input
  )
  return { result, requests: platform.requests, auth }
}

function planned(result: Call["result"], method: string, path: string): void {
  expect(result).toMatchObject({ ok: true, dryRun: true, action: { method, path } })
}

describe("automation tools", () => {
  it("registers in order", () => {
    expect(automationTools.map((tool) => tool.name)).toEqual([
      "list_automations",
      "create_automation",
      "get_automation",
      "update_automation",
      "delete_automation",
      "run_automation",
      "list_automation_runs",
      "get_automation_run",
      "redeliver_webhook",
      "test_automation",
      "list_automation_templates",
      "trigger_automation",
      "create_automation_trigger_secret"
    ])
  })

  it("lists automations, paged and not", async () => {
    const { result } = await call(listAutomations, { page: 1, limit: 10 })
    expect(result).toMatchObject({ ok: true, data: { items: [{ id: "auto_1" }] } })
    expect((await call(listAutomations, {})).result.ok).toBe(true)
  })

  it("creates an automation from a payload", async () => {
    const input = { name: "hourly", scopeId: "spc_1", payload: PAYLOAD }
    const { result, requests } = await call(createAutomation, input)
    expect(result).toMatchObject({ ok: true, data: { id: "auto_1" } })
    expect(requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/v1/teams/team_1/automations",
      body: { name: "hourly", scopeId: "spc_1", payload: PAYLOAD }
    })
  })

  it("creates an automation from a template", async () => {
    const input = { name: "alert", template: "tpl_1", params: { threshold: 30 } }
    const { requests } = await call(createAutomation, input)
    expect(requests.at(-1)?.body).toEqual({
      name: "alert",
      template: "tpl_1",
      params: { threshold: 30 }
    })
  })

  it("refuses both a payload and a template", async () => {
    const input = { name: "x", payload: PAYLOAD, template: "tpl_1" }
    const { result, requests } = await call(createAutomation, input)
    expect(result).toMatchObject({
      ok: false,
      code: "usage",
      message: "payload and template are mutually exclusive"
    })
    expect(requests).toEqual([])
  })

  it("refuses neither a payload nor a template", async () => {
    const { result } = await call(createAutomation, { name: "x" })
    expect(result).toMatchObject({
      ok: false,
      code: "usage",
      message: "one of payload or template is required"
    })
  })

  it("rejects a payload without a chain", async () => {
    const input = { name: "x", payload: { trigger: PAYLOAD.trigger } }
    expect((await call(createAutomation, input)).result).toMatchObject({ code: "usage" })
  })

  it("sends a valid payload exactly as given", async () => {
    const payload = {
      trigger: { type: "event", config: { capability: "temperature" } },
      chain: [
        { kind: "condition", config: { op: "gt", value: 30 } },
        { kind: "action", type: "notification", config: { channel: "email" } }
      ],
      template: null
    }
    const { requests } = await call(createAutomation, { name: "hot", payload })
    expect((requests.at(-1)?.body as { payload: unknown }).payload).toEqual(payload)
  })

  it("refuses a chain step that matches no step type before sending", async () => {
    const payload = { ...PAYLOAD, chain: [...PAYLOAD.chain, { type: "notification" }] }
    const { result, requests } = await call(createAutomation, { name: "x", payload })
    expect(result).toMatchObject({
      ok: false,
      code: "usage",
      message: "payload.chain.1: unknown step type"
    })
    expect(requests).toEqual([])
  })

  it("refuses a payload field the SDK would drop before sending", async () => {
    const payload = { ...PAYLOAD, trigger: { ...PAYLOAD.trigger, cron: "0 * * * *" } }
    const { result, requests } = await call(updateAutomation, { automationId: "auto_1", payload })
    expect(result).toMatchObject({
      ok: false,
      code: "usage",
      message: "payload.trigger.cron: unknown field"
    })
    expect(requests).toEqual([])
  })

  it("plans a create on a dry run", async () => {
    const input = { name: "hourly", payload: PAYLOAD, dryRun: true }
    const { result, requests } = await call(createAutomation, input)
    planned(result, "POST", "/v1/teams/team_1/automations")
    expect(requests.some((r) => r.method === "POST")).toBe(false)
  })

  it("fetches an automation", async () => {
    const { result } = await call(getAutomation, { automationId: "auto_1" })
    expect(result).toMatchObject({ ok: true, data: { id: "auto_1", enabled: true } })
  })

  it("updates only the fields given", async () => {
    const input = {
      automationId: "auto_1",
      name: "daily",
      enabled: false,
      scopeId: "spc_1",
      payload: PAYLOAD
    }
    const { result, requests } = await call(updateAutomation, input)
    expect(result).toMatchObject({ ok: true, data: { id: "auto_1" } })
    expect(requests.at(-1)).toMatchObject({
      method: "PATCH",
      path: "/v1/teams/team_1/automations/auto_1",
      body: { name: "daily", enabled: false, scopeId: "spc_1", payload: PAYLOAD }
    })
    const retemplate = { automationId: "auto_1", template: "tpl_1", params: { threshold: 1 } }
    const { requests: again } = await call(updateAutomation, retemplate)
    expect(again.at(-1)?.body).toEqual({ template: "tpl_1", params: { threshold: 1 } })
  })

  it("refuses an update with both a payload and a template", async () => {
    const input = { automationId: "auto_1", payload: PAYLOAD, template: "tpl_1" }
    expect((await call(updateAutomation, input)).result).toMatchObject({ code: "usage" })
  })

  it("plans an update on a dry run", async () => {
    const input = { automationId: "auto_1", enabled: true, dryRun: true }
    planned(
      (await call(updateAutomation, input)).result,
      "PATCH",
      "/v1/teams/team_1/automations/auto_1"
    )
  })

  it("deletes an automation, and plans it on a dry run", async () => {
    const { result } = await call(deleteAutomation, { automationId: "auto_1" })
    expect(result).toEqual({ ok: true })
    const dry = await call(deleteAutomation, { automationId: "auto_1", dryRun: true })
    planned(dry.result, "DELETE", "/v1/teams/team_1/automations/auto_1")
    expect(dry.requests.some((r) => r.method === "DELETE")).toBe(false)
  })

  it("queues a manual run, and plans it on a dry run", async () => {
    const { result } = await call(runAutomation, { automationId: "auto_1" })
    expect(result).toMatchObject({ ok: true, data: { id: "run_1" } })
    const dry = await call(runAutomation, { automationId: "auto_1", dryRun: true })
    planned(dry.result, "POST", "/v1/teams/team_1/automations/auto_1/runs")
  })

  it("lists an automation's runs", async () => {
    const { result } = await call(listAutomationRuns, { automationId: "auto_1", page: 1, limit: 5 })
    expect(result).toMatchObject({
      ok: true,
      data: { items: [{ id: "run_1", status: "queued" }, { id: "run_2" }] }
    })
    expect((await call(listAutomationRuns, { automationId: "auto_1" })).result.ok).toBe(true)
  })

  it("returns a fired alert's decisions with its run, and none with the others", async () => {
    const { result } = await call(listAutomationRuns, { automationId: "auto_1" })
    const {
      data: { items }
    } = result as { data: { items: Record<string, unknown>[] } }
    expect((items[0] as { decisions?: unknown }).decisions).toBeUndefined()
    expect(items[1]).toMatchObject({ id: "run_2", decisions: DECISIONS })
  })

  it("fetches one run with each step's outcome", async () => {
    const { result, requests } = await call(getAutomationRun, {
      automationId: "auto_1",
      runId: "run_3"
    })
    expect(result).toMatchObject({
      ok: true,
      data: {
        id: "run_3",
        status: "failed",
        steps: [{ index: 0 }, { index: 1, type: "outbound-webhook", outcome: "failed" }]
      }
    })
    expect(requests.at(-1)).toMatchObject({
      method: "GET",
      path: "/v1/teams/team_1/automations/auto_1/runs/run_3"
    })
    expect(getAutomationRun.mutating).toBe(false)
  })

  it("rejects a run fetch without a run id", async () => {
    const { result, requests } = await call(getAutomationRun, { automationId: "auto_1" })
    expect(result).toMatchObject({ ok: false, code: "usage" })
    expect(requests).toEqual([])
  })

  it("points a manual run at the tool that reads its outcome", () => {
    expect(runAutomation.description).toContain("get_automation_run")
  })

  it("sends a failed webhook step again", async () => {
    const { result, requests } = await call(redeliverWebhook, {
      automationId: "auto_1",
      runId: "run_3",
      stepIndex: 1
    })
    expect(result).toMatchObject({ ok: true, data: { index: 1, outcome: "pending" } })
    expect(requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/v1/teams/team_1/automations/auto_1/runs/run_3/webhook-deliveries",
      body: { stepIndex: 1 }
    })
    expect(redeliverWebhook.mutating).toBe(true)
  })

  it("plans a webhook redelivery on a dry run without sending it", async () => {
    const { result, requests } = await call(redeliverWebhook, {
      automationId: "auto_1",
      runId: "run_3",
      stepIndex: 1,
      dryRun: true
    })
    expect(result).toEqual({
      ok: true,
      dryRun: true,
      action: {
        method: "POST",
        path: "/v1/teams/team_1/automations/auto_1/runs/run_3/webhook-deliveries",
        body: { stepIndex: 1 }
      }
    })
    expect(requests.some((r) => r.method === "POST")).toBe(false)
  })

  it("rejects a redelivery without a whole, non-negative step index", async () => {
    for (const stepIndex of [undefined, -1, 1.5]) {
      const { result, requests } = await call(redeliverWebhook, {
        automationId: "auto_1",
        runId: "run_3",
        stepIndex
      })
      expect(result).toMatchObject({ ok: false, code: "usage" })
      expect(requests).toEqual([])
    }
  })

  it("rejects a runs list without an automation", async () => {
    expect((await call(listAutomationRuns, {})).result).toMatchObject({ code: "usage" })
  })

  it("lists the team's catalogue with what each template needs and which devices can use it", async () => {
    const { result, requests } = await call(listAutomationTemplates, {})
    expect(result).toMatchObject({
      ok: true,
      data: [{ id: "tpl_1", needs: ["reading"], usable: true, devices: ["dev_1"] }]
    })
    expect(requests.at(-1)?.path).toBe("/v1/teams/team_1/automation-templates")
  })

  it("lists a device's templates", async () => {
    const { result, requests } = await call(listAutomationTemplates, { deviceId: "dev_1" })
    expect(result).toMatchObject({ ok: true, data: [{ id: "tpl_1" }] })
    expect(requests.at(-1)?.path).toBe("/v1/teams/team_1/devices/dev_1/automation-templates")
  })

  it("fires a trigger with its secret, not the API token", async () => {
    const input = { secret: "qma_s", context: { reading: 31 } }
    const { result, requests, auth } = await call(triggerAutomation, input)
    expect(result).toMatchObject({ ok: true, data: { id: "run_2" } })
    expect(requests).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/v1/automations/trigger",
        body: { reading: 31 }
      })
    ])
    expect(auth).toEqual(["Bearer qma_s"])
  })

  it.each([
    ["data.runId", { runId: "run_top", data: { runId: "run_2" } }],
    ["the top-level runId", { runId: "run_2" }]
  ])("reads the run id from %s when the platform answers in the earlier shape", async (_, body) => {
    const platform = fakePlatform({ "POST /v1/automations/trigger": { status: 200, body } })
    const result = await callTool(
      triggerAutomation,
      (dryRun) => new Session({ token: "qm_tok_x", fetch: platform.fetch, dryRun }),
      { secret: "qma_s" }
    )
    expect(result).toMatchObject({ ok: true, data: { id: "run_2" } })
  })

  it("fires a trigger with no body when the context is empty", async () => {
    const { requests } = await call(triggerAutomation, { secret: "qma_s", context: {} })
    expect(requests.at(-1)).not.toHaveProperty("body")
    const { requests: none } = await call(triggerAutomation, { secret: "qma_s" })
    expect(none.at(-1)).not.toHaveProperty("body")
  })

  it("plans a trigger on a dry run", async () => {
    const dry = await call(triggerAutomation, { secret: "qma_s", dryRun: true })
    planned(dry.result, "POST", "/v1/automations/trigger")
    expect(dry.requests).toEqual([])
  })

  it("rejects a trigger without a secret", async () => {
    expect((await call(triggerAutomation, { secret: "" })).result).toMatchObject({ code: "usage" })
  })

  it("reads a trigger secret from data when the platform also sends top-level copies", async () => {
    const issued = { url: "https://api.qualithm.com/v1/automations/trigger", secret: "qma_s" }
    const platform = fakePlatform({
      ...DEFAULT_ROUTES,
      "POST /v1/teams/team_1/automations/auto_1/trigger-secret": {
        status: 201,
        body: { url: "stale", secret: "stale", data: issued }
      }
    })
    const result = await callTool(
      createAutomationTriggerSecret,
      (dryRun) => new Session({ token: "qm_tok_x", fetch: platform.fetch, dryRun }),
      { automationId: "auto_1" }
    )
    expect(result).toMatchObject({ ok: true, data: issued })
  })

  it("creates a trigger secret, and plans it on a dry run", async () => {
    const { result } = await call(createAutomationTriggerSecret, { automationId: "auto_1" })
    expect(result).toMatchObject({ ok: true, data: { secret: "qma_s" } })
    const dry = await call(createAutomationTriggerSecret, { automationId: "auto_1", dryRun: true })
    planned(dry.result, "POST", "/v1/teams/team_1/automations/auto_1/trigger-secret")
  })
})

describe("test_automation", () => {
  it("tests a saved automation against a device's latest reading", async () => {
    const { result, requests } = await call(testAutomation, {
      automationId: "auto_1",
      deviceId: "dev_1"
    })
    expect(result).toMatchObject({
      ok: true,
      data: { matched: false, reason: "trigger_not_matched", decisions: DECISIONS }
    })
    expect(requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/v1/teams/team_1/automations/auto_1/test",
      body: { deviceId: "dev_1" }
    })
  })

  it("tests a saved automation against a sample", async () => {
    const sample = { metrics: { temp: 31 }, state: "online" }
    const { requests } = await call(testAutomation, { automationId: "auto_1", sample })
    expect(requests.at(-1)?.body).toEqual({ sample })
  })

  it("tests a draft payload", async () => {
    const input = { name: "hot", scopeId: "spc_1", payload: PAYLOAD, deviceId: "dev_1" }
    const { result, requests } = await call(testAutomation, input)
    expect(result.ok).toBe(true)
    expect(requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/v1/teams/team_1/automations/test",
      body: { name: "hot", scopeId: "spc_1", payload: PAYLOAD, deviceId: "dev_1" }
    })
  })

  it("tests a draft template", async () => {
    const input = { template: "tpl_1", params: { threshold: 30 }, sample: { metrics: { t: 1 } } }
    const { requests } = await call(testAutomation, input)
    expect(requests.at(-1)?.body).toEqual({
      template: "tpl_1",
      params: { threshold: 30 },
      sample: { metrics: { t: 1 } }
    })
  })

  it("asks for a test notification for a saved automation and a draft", async () => {
    const saved = await call(testAutomation, {
      automationId: "auto_1",
      deviceId: "dev_1",
      notify: true
    })
    expect(saved.requests.at(-1)?.body).toEqual({ deviceId: "dev_1", notify: true })
    const draft = await call(testAutomation, {
      payload: PAYLOAD,
      deviceId: "dev_1",
      notify: true
    })
    expect(draft.requests.at(-1)?.body).toEqual({
      payload: PAYLOAD,
      deviceId: "dev_1",
      notify: true
    })
  })

  it("refuses draft fields with a saved automation", async () => {
    const { result, requests } = await call(testAutomation, {
      automationId: "auto_1",
      payload: PAYLOAD
    })
    expect(result).toMatchObject({ ok: false, code: "usage" })
    expect(requests).toEqual([])
  })

  it("refuses a test with nothing to test", async () => {
    const { result, requests } = await call(testAutomation, { deviceId: "dev_1" })
    expect(result).toMatchObject({
      ok: false,
      code: "usage",
      message: "one of automationId, payload or template is required"
    })
    expect(requests).toEqual([])
  })

  it("refuses a payload and a template together", async () => {
    const { result } = await call(testAutomation, { payload: PAYLOAD, template: "tpl_1" })
    expect(result).toMatchObject({ ok: false, code: "usage" })
  })

  it("is read-only and names both operations", () => {
    expect(testAutomation.mutating).toBe(false)
    expect(testAutomation.operations).toEqual(["testAutomation", "testDraftAutomation"])
  })
})

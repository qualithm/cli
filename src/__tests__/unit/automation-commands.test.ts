import { describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import { callTool } from "../../mcp.ts"
import { Session } from "../../platform.ts"
import {
  getAutomationRun,
  listAutomationRuns,
  redeliverWebhook,
  testAutomation
} from "../../tools/automations.ts"
import { capture, DEFAULT_ROUTES, fakePlatform } from "./fake-platform.ts"

const QUIET = {
  id: "run_1",
  automationId: "auto_1",
  triggerType: "manual",
  status: "skipped",
  steps: [],
  lastError: null,
  triggeredAt: "2026-10-01T00:00:00.000Z",
  executedAt: null
}

const FIRED = {
  ...QUIET,
  id: "run_2",
  triggerType: "event",
  status: "succeeded",
  decisions: [
    {
      key: "channel",
      label: "Channel",
      value: "push",
      source: "automation",
      docsUrl: "https://docs.qualithm.com/notifications"
    }
  ]
}

const ROUTES = {
  ...DEFAULT_ROUTES,
  "GET /v1/teams/team_1/automations/auto_1/runs": {
    status: 200,
    body: { data: { items: [QUIET, FIRED], current: 1, last: 1, total: 2, limit: 20 } }
  }
}

describe("qualithm automation runs", () => {
  it("lists runs and prints a fired alert's decisions", async () => {
    const c = capture({}, ROUTES)

    expect(await run(["automation", "runs", "auto_1"], c.io)).toBe(0)

    const out = c.out()
    expect(out).toMatch(/^ID\s+OUTCOME\s+TRIGGER\s+TRIGGERED\n/)
    expect(out).toMatch(/run_1\s+skipped\s+manual/)
    expect(out).toMatch(/run_2\s+succeeded\s+event/)
    expect(out).toContain(
      "\nDecided for run run_2\nChannel  push  https://docs.qualithm.com/notifications\n"
    )
    expect(out).not.toContain("Decided for run run_1")
  })

  it("names the zones a partial list is missing, in text and in JSON", async () => {
    const partial = {
      ...ROUTES,
      "GET /v1/teams/team_1/automations/auto_1/runs": {
        status: 200,
        body: {
          data: { items: [QUIET], nextCursor: null, unavailableZones: ["de-fra-a", "us-nyc-a"] }
        }
      }
    }
    const text = capture({}, partial)
    expect(await run(["automation", "runs", "auto_1"], text.io)).toBe(0)
    expect(text.out()).toContain("run_1")
    expect(
      text
        .out()
        .endsWith(
          "\nincomplete: no answer from de-fra-a, us-nyc-a, so anything from there is missing; rerun to see it\n"
        )
    ).toBe(true)

    const json = capture({}, partial)
    expect(await run(["automation", "runs", "auto_1", "--json"], json.io)).toBe(0)
    expect(JSON.parse(json.out())).toMatchObject({
      ok: true,
      data: { items: [{ id: "run_1" }], unavailableZones: ["de-fra-a", "us-nyc-a"] }
    })
  })

  it("says nothing about zones for a complete list", async () => {
    const c = capture({}, ROUTES)
    expect(await run(["automation", "runs", "auto_1"], c.io)).toBe(0)
    expect(c.out()).not.toContain("incomplete")
  })

  it("accepts the plural resource name", async () => {
    const c = capture({}, ROUTES)

    expect(await run(["automations", "runs", "auto_1"], c.io)).toBe(0)
    expect(c.out()).toContain("run_2")
  })

  it("returns the same data as list_automation_runs with --json", async () => {
    const c = capture({}, ROUTES)
    expect(await run(["automation", "runs", "auto_1", "--json"], c.io)).toBe(0)

    const fake = fakePlatform(ROUTES)
    const tool = await callTool(
      listAutomationRuns,
      (dryRun) => new Session({ token: "qm_tok_x", fetch: fake.fetch, dryRun }),
      { automationId: "auto_1" }
    )
    // The envelope is the tool's result as JSON: dates become strings, unset fields drop out.
    expect(JSON.parse(c.out())).toEqual(JSON.parse(JSON.stringify(tool)))
  })

  it("asks for the automation id", async () => {
    const c = capture({}, ROUTES)

    expect(await run(["automation", "runs"], c.io)).toBe(2)
  })
})

const TESTED = {
  matched: false,
  reason: "condition_halted",
  device: null,
  reading: { source: "latest", metrics: { temp: 21 }, seenAt: null },
  trigger: { type: "telemetry", matched: true },
  compared: [
    { index: 1, metric: "temp", op: "gt", expected: 30, actual: 21, passed: false },
    { index: 2, metric: "rh", op: "lt", expected: 80, actual: null, passed: false }
  ],
  steps: [],
  actions: [{ index: 3, type: "notify", config: {} }],
  decisions: FIRED.decisions
}

const TEST_ROUTES = {
  ...DEFAULT_ROUTES,
  "POST /v1/teams/team_1/automations/auto_1/test": { status: 200, body: { data: TESTED } }
}

describe("qualithm automation test", () => {
  it("prints the verdict, each comparison, the actions and the decisions", async () => {
    const c = capture({}, TEST_ROUTES)

    expect(await run(["automation", "test", "auto_1", "--device", "dev_1"], c.io)).toBe(0)

    const out = c.out()
    expect(out).toMatch(/^Would not fire: condition halted\n/)
    expect(out).toMatch(/METRIC\s+OP\s+EXPECTED\s+ACTUAL\s+PASSED\n/)
    expect(out).toMatch(/temp\s+gt\s+30\s+21\s+no\n/)
    expect(out).toMatch(/rh\s+lt\s+80\s+-\s+no\n/)
    expect(out).toMatch(/ACTION\nnotify\n/)
    expect(out).toContain(
      "\nDecided for this test\nChannel  push  https://docs.qualithm.com/notifications\n"
    )
  })

  it("says when it would fire, with no comparisons or actions", async () => {
    const fired = {
      ...TESTED,
      matched: true,
      reason: undefined,
      compared: [],
      actions: [],
      decisions: []
    }
    const c = capture(
      {},
      {
        ...DEFAULT_ROUTES,
        "POST /v1/teams/team_1/automations/auto_1/test": { status: 200, body: { data: fired } }
      }
    )

    expect(await run(["automation", "test", "auto_1"], c.io)).toBe(0)
    expect(c.out()).toBe("Would fire\n")
  })

  it("returns the same data as test_automation with --json", async () => {
    const c = capture({}, TEST_ROUTES)
    expect(await run(["automation", "test", "auto_1", "--json"], c.io)).toBe(0)

    const fake = fakePlatform(TEST_ROUTES)
    const tool = await callTool(
      testAutomation,
      (dryRun) => new Session({ token: "qm_tok_x", fetch: fake.fetch, dryRun }),
      { automationId: "auto_1" }
    )
    expect(JSON.parse(c.out())).toEqual(JSON.parse(JSON.stringify(tool)))
  })

  it("asks for the automation id", async () => {
    const c = capture({}, TEST_ROUTES)

    expect(await run(["automation", "test"], c.io)).toBe(2)
  })
})

const CATALOGUE = [
  {
    id: "tpl_hot",
    version: 1,
    name: "Too hot",
    description: "alert above a temperature",
    trigger: "telemetry",
    slots: [],
    needs: ["reading"],
    usable: true,
    devices: ["dev_1", "dev_2"]
  },
  {
    id: "tpl_hook",
    version: 1,
    name: "On webhook",
    description: "run on a webhook",
    trigger: "webhook",
    slots: [],
    needs: ["webhook", "command"],
    usable: false,
    devices: []
  }
]

const TEMPLATE_ROUTES = {
  ...DEFAULT_ROUTES,
  "GET /v1/teams/team_1/automation-templates": { status: 200, body: { data: CATALOGUE } },
  "GET /v1/teams/team_1/devices/dev_1/automation-templates": {
    status: 200,
    body: {
      data: [
        {
          id: "tpl_hot",
          version: 1,
          name: "Too hot",
          description: "",
          trigger: "telemetry",
          slots: []
        }
      ]
    }
  }
}

describe("qualithm automation templates", () => {
  it("lists the team's catalogue with what each needs and how many devices can use it", async () => {
    const c = capture({}, TEMPLATE_ROUTES)

    expect(await run(["automation", "templates"], c.io)).toBe(0)

    const out = c.out()
    expect(out).toMatch(/^ID\s+NAME\s+TRIGGER\s+NEEDS\s+DEVICES\n/)
    expect(out).toMatch(/tpl_hot\s+Too hot\s+telemetry\s+reading\s+2\n/)
    expect(out).toMatch(/tpl_hook\s+On webhook\s+webhook\s+webhook, command\s+none can use it\n/)
  })

  it("lists a device's templates without the team columns", async () => {
    const c = capture({}, TEMPLATE_ROUTES)

    expect(await run(["automation", "templates", "--device", "dev_1"], c.io)).toBe(0)
    expect(c.out()).toBe("ID       NAME     TRIGGER\ntpl_hot  Too hot  telemetry\n")
  })
})

const WEBHOOK_STEP = {
  index: 1,
  kind: "action",
  type: "outbound-webhook",
  outcome: "failed",
  error: "endpoint answered 503"
}

const FAILED = {
  ...FIRED,
  id: "run_3",
  status: "failed",
  steps: [{ index: 0, kind: "condition", outcome: "passed" }, WEBHOOK_STEP],
  lastError: "endpoint answered 503",
  executedAt: "2026-10-01T00:00:01.000Z"
}

const RUN_ROUTES = {
  ...DEFAULT_ROUTES,
  "GET /v1/teams/team_1/automations/auto_1/runs/run_3": { status: 200, body: { data: FAILED } },
  "POST /v1/teams/team_1/automations/auto_1/runs/run_3/webhook-deliveries": {
    status: 202,
    body: { data: { index: 1, kind: "action", type: "outbound-webhook", outcome: "pending" } }
  }
}

describe("qualithm automation run", () => {
  it("prints the run's outcome, each step's and its decisions", async () => {
    const c = capture({}, RUN_ROUTES)

    expect(await run(["automation", "run", "auto_1", "run_3"], c.io)).toBe(0)

    const out = c.out()
    expect(out).toMatch(/^id\s+run_3\n/)
    expect(out).toMatch(/outcome\s+failed\n/)
    expect(out).toMatch(/lastError\s+endpoint answered 503\n/)
    expect(out).toMatch(/STEP\s+KIND\s+TYPE\s+OUTCOME\s+ERROR\n/)
    expect(out).toMatch(/0\s+condition\s+-\s+passed\s+-\n/)
    expect(out).toMatch(/1\s+action\s+outbound-webhook\s+failed\s+endpoint answered 503\n/)
    expect(out).toContain("\nDecided for run run_3\n")
  })

  it("prints no step table for a run with no steps", async () => {
    const c = capture(
      {},
      {
        ...DEFAULT_ROUTES,
        "GET /v1/teams/team_1/automations/auto_1/runs/run_1": { status: 200, body: { data: QUIET } }
      }
    )

    expect(await run(["automation", "run", "auto_1", "run_1"], c.io)).toBe(0)
    expect(c.out()).not.toContain("STEP")
  })

  it("returns the same data as get_automation_run with --json", async () => {
    const c = capture({}, RUN_ROUTES)
    expect(await run(["automation", "run", "auto_1", "run_3", "--json"], c.io)).toBe(0)

    const fake = fakePlatform(RUN_ROUTES)
    const tool = await callTool(
      getAutomationRun,
      (dryRun) => new Session({ token: "qm_tok_x", fetch: fake.fetch, dryRun }),
      { automationId: "auto_1", runId: "run_3" }
    )
    expect(JSON.parse(c.out())).toEqual(JSON.parse(JSON.stringify(tool)))
  })

  it("asks for the run id", async () => {
    const c = capture({}, RUN_ROUTES)

    expect(await run(["automation", "run", "auto_1"], c.io)).toBe(2)
    expect(c.err()).toContain("run id is required")
  })
})

describe("qualithm automation redeliver", () => {
  it("sends the failed webhook step again", async () => {
    const c = capture({}, RUN_ROUTES)

    expect(await run(["automation", "redeliver", "auto_1", "run_3", "--step", "1"], c.io)).toBe(0)

    expect(c.out()).toBe("webhook step 1 of run run_3 sent again: pending\n")
    expect(c.requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/v1/teams/team_1/automations/auto_1/runs/run_3/webhook-deliveries",
      body: { stepIndex: 1 }
    })
  })

  it("plans the redelivery on --dry-run without sending it", async () => {
    const c = capture({}, RUN_ROUTES)

    expect(
      await run(["automation", "redeliver", "auto_1", "run_3", "--step", "1", "--dry-run"], c.io)
    ).toBe(0)

    expect(c.out()).toContain(
      "Nothing was changed. This would:\n\n  POST /v1/teams/team_1/automations/auto_1/runs/run_3/webhook-deliveries"
    )
    expect(c.requests.some((r) => r.method === "POST")).toBe(false)
  })

  it("returns the same data as redeliver_webhook with --json", async () => {
    const c = capture({}, RUN_ROUTES)
    expect(
      await run(["automation", "redeliver", "auto_1", "run_3", "--step", "1", "--json"], c.io)
    ).toBe(0)

    const fake = fakePlatform(RUN_ROUTES)
    const tool = await callTool(
      redeliverWebhook,
      (dryRun) => new Session({ token: "qm_tok_x", fetch: fake.fetch, dryRun }),
      { automationId: "auto_1", runId: "run_3", stepIndex: 1 }
    )
    expect(JSON.parse(c.out())).toEqual(JSON.parse(JSON.stringify(tool)))
  })

  it("asks for the step", async () => {
    const c = capture({}, RUN_ROUTES)

    expect(await run(["automation", "redeliver", "auto_1", "run_3"], c.io)).toBe(2)
    expect(c.err()).toContain("--step is required")
    expect(c.requests.some((r) => r.method === "POST")).toBe(false)
  })
})

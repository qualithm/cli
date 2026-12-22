import { AutomationsApi } from "@qualithm/platform"
import { z } from "zod"

import { CliError } from "../envelope.ts"
import { automationPayload } from "./definition.ts"
import { defineTool, dryRunInput, pageInput, type Tool } from "./tool.ts"

const automationId = (what: string): z.ZodString =>
  z.string().min(1).describe(`id of the automation ${what}`)

const scopeId = (description: string): z.ZodOptional<z.ZodString> =>
  z.string().min(1).optional().describe(description)

// The SDK's models check the trigger and chain's fields; the platform validates their values.
const payload = (
  description: string
): z.ZodOptional<
  z.ZodObject<{
    trigger: z.ZodRecord<z.ZodString, z.ZodUnknown>
    chain: z.ZodArray<z.ZodRecord<z.ZodString, z.ZodUnknown>>
  }>
> =>
  z
    .looseObject({
      trigger: z.record(z.string(), z.unknown()),
      chain: z.array(z.record(z.string(), z.unknown()))
    })
    .optional()
    .describe(description)

const params = (description: string): z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>> =>
  z.record(z.string(), z.unknown()).optional().describe(description)

/**
 * Refuses a payload and a template together: the template expands into the chain server-side.
 *
 * @param input - the tool input
 * @param input.payload - the trigger and chain document, if given
 * @param input.template - the template id, if given
 * @throws {CliError} when both are given
 */
function exclusive(input: { payload?: unknown; template?: string }): void {
  if (input.payload !== undefined && input.template !== undefined) {
    throw new CliError("payload and template are mutually exclusive")
  }
}

/** Lists the team's automations. */
export const listAutomations = defineTool({
  name: "list_automations",
  description: "List automations for the token's team.",
  mutating: false,
  operations: ["listAutomations"],
  input: { ...pageInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(AutomationsApi).listAutomations({
      teamId,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.limit === undefined ? {} : { limit: input.limit })
    })
    return data
  }
})

/** Creates an automation from a full payload or from a catalogue template. */
export const createAutomation = defineTool({
  name: "create_automation",
  description:
    "Create an automation from a full trigger+chain payload, or from a catalogue template with slot values.",
  mutating: true,
  operations: ["createAutomation"],
  input: {
    name: z.string().min(1).describe("automation name"),
    scopeId: scopeId("id of the scope to bind the automation to; omit for team-wide"),
    payload: payload(
      "automation document: trigger plus ordered condition/action chain; exclusive with template"
    ),
    template: z
      .string()
      .min(1)
      .optional()
      .describe("id of the catalogue template to expand; exclusive with payload"),
    params: params("template slot values, used with template"),
    ...dryRunInput
  },
  run: async (session, input) => {
    exclusive(input)
    if (input.payload === undefined && input.template === undefined) {
      throw new CliError("one of payload or template is required")
    }
    const payload = input.payload === undefined ? undefined : automationPayload(input.payload)
    const teamId = await session.teamId()
    const { data } = await session.client.api(AutomationsApi).createAutomation({
      teamId,
      createAutomationRequest: {
        name: input.name,
        ...(input.scopeId === undefined ? {} : { scopeId: input.scopeId }),
        ...(payload === undefined ? {} : { payload }),
        ...(input.template === undefined ? {} : { template: input.template }),
        ...(input.params === undefined ? {} : { params: input.params })
      }
    })
    return data
  }
})

/** Fetches one automation with its chain. */
export const getAutomation = defineTool({
  name: "get_automation",
  description: "Fetch a single automation by id, including its chain.",
  mutating: false,
  operations: ["getAutomation"],
  input: { automationId: automationId("to fetch") },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(AutomationsApi)
      .getAutomation({ teamId, automationId: input.automationId })
    return data
  }
})

/** Updates an automation; unset fields stay unchanged. */
export const updateAutomation = defineTool({
  name: "update_automation",
  description:
    "Update an automation's name, scope, chain or template params, or enable or disable it.",
  mutating: true,
  operations: ["updateAutomation"],
  input: {
    automationId: automationId("to update"),
    name: z.string().min(1).optional().describe("new automation name"),
    enabled: z
      .boolean()
      .optional()
      .describe("true so its trigger fires, false to pause it without deleting it"),
    scopeId: scopeId("new scope id to bind the automation to"),
    payload: payload("new trigger+chain document"),
    template: z.string().min(1).optional().describe("template id to re-expand the chain from"),
    params: params("template slot values, required with template"),
    ...dryRunInput
  },
  run: async (session, input) => {
    exclusive(input)
    const payload = input.payload === undefined ? undefined : automationPayload(input.payload)
    const teamId = await session.teamId()
    const { data } = await session.client.api(AutomationsApi).updateAutomation({
      teamId,
      automationId: input.automationId,
      updateAutomationRequest: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        ...(input.scopeId === undefined ? {} : { scopeId: input.scopeId }),
        ...(payload === undefined ? {} : { payload }),
        ...(input.template === undefined ? {} : { template: input.template }),
        ...(input.params === undefined ? {} : { params: input.params })
      }
    })
    return data
  }
})

/** Deletes one automation. */
export const deleteAutomation = defineTool({
  name: "delete_automation",
  description: "Delete an automation by id.",
  mutating: true,
  operations: ["deleteAutomation"],
  input: { automationId: automationId("to delete"), ...dryRunInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client
      .api(AutomationsApi)
      .deleteAutomation({ teamId, automationId: input.automationId })
    return undefined
  }
})

/** Queues a manual run of an automation. */
export const runAutomation = defineTool({
  name: "run_automation",
  description:
    "Queue a manual run of an automation. Read its outcome with get_automation_run, using the id it returns.",
  mutating: true,
  operations: ["createAutomationRun"],
  input: { automationId: automationId("to run"), ...dryRunInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(AutomationsApi)
      .createAutomationRun({ teamId, automationId: input.automationId })
    return data
  }
})

/** Lists an automation's execution summaries. */
export const listAutomationRuns = defineTool({
  name: "list_automation_runs",
  description: "List execution summaries for an automation.",
  mutating: false,
  operations: ["listAutomationRuns"],
  input: { automationId: automationId("to list runs for"), ...pageInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const response = await session.client.api(AutomationsApi).listAutomationRunsRaw({
      teamId,
      automationId: input.automationId,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.limit === undefined ? {} : { limit: input.limit })
    })
    // A fired alert's decisions pass through as the platform sent them, ahead of the typed client.
    const body = (await response.raw.clone().json()) as {
      data?: { items?: { decisions?: unknown }[] }
    }
    const { data } = await response.value()
    const sent = body.data?.items ?? []
    return {
      ...data,
      items: data.items.map((run, index) => {
        const decisions = sent[index]?.decisions
        return Array.isArray(decisions) ? { ...run, decisions } : run
      })
    }
  }
})

/** Fetches one run of an automation, with each step's outcome. */
export const getAutomationRun = defineTool({
  name: "get_automation_run",
  description:
    "Fetch one run of an automation by id, with its outcome and each step's: pending until the chain has run. A failed webhook step can be sent again with redeliver_webhook.",
  mutating: false,
  operations: ["getAutomationRun"],
  input: {
    automationId: automationId("the run belongs to"),
    runId: z
      .string()
      .min(1)
      .describe("id of the run, as run_automation or list_automation_runs gave it")
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(AutomationsApi)
      .getAutomationRun({ teamId, automationId: input.automationId, runId: input.runId })
    return data
  }
})

/** Sends a run's failed webhook step again. */
export const redeliverWebhook = defineTool({
  name: "redeliver_webhook",
  description:
    "Send a run's failed webhook step again, with the same body and idempotency key, to the step's current URL. The step is pending until the delivery settles; read it with get_automation_run. A failed delivery can be sent again for 7 days.",
  mutating: true,
  operations: ["createWebhookDelivery"],
  input: {
    automationId: automationId("the run belongs to"),
    runId: z.string().min(1).describe("id of the run whose webhook step failed"),
    stepIndex: z
      .number()
      .int()
      .min(0)
      .describe("index of the failed webhook step, as get_automation_run lists it"),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(AutomationsApi).createWebhookDelivery({
      teamId,
      automationId: input.automationId,
      runId: input.runId,
      createWebhookDeliveryRequest: { stepIndex: input.stepIndex }
    })
    return data
  }
})

const sample = z
  .looseObject({
    metrics: z
      .record(z.string(), z.number())
      .optional()
      .describe("the metrics the sample reports, by name"),
    topic: z
      .string()
      .min(1)
      .optional()
      .describe("the topic it stands for; the trigger's own when omitted"),
    state: z
      .enum(["online", "offline"])
      .optional()
      .describe("the connectivity state it stands for; the device's when omitted")
  })
  .optional()
  .describe("a reading to test against in place of the device's latest")

/** Tests a saved automation, or a draft, against a device's latest reading or a sample. */
export const testAutomation = defineTool({
  name: "test_automation",
  description:
    "Test what an automation would do with a device's latest reading, or a sample, without running it: whether it would fire, why not, each comparison and the actions it would take. Nothing is run, recorded or counted. Pass automationId for a saved automation, or a draft's payload or template.",
  mutating: false,
  operations: ["testAutomation", "testDraftAutomation"],
  input: {
    automationId: z
      .string()
      .min(1)
      .optional()
      .describe("id of the saved automation to test; omit to test a draft"),
    name: z.string().min(1).optional().describe("the draft's name"),
    scopeId: scopeId("the draft's scope id; omit for team-wide"),
    payload: payload("the draft's trigger+chain document; exclusive with template"),
    template: z
      .string()
      .min(1)
      .optional()
      .describe("id of the catalogue template the draft expands; exclusive with payload"),
    params: params("the draft's template slot values, used with template"),
    deviceId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "id of the device whose latest reading to test against; the trigger's own device when omitted, and required for a draft without a sample"
      ),
    sample,
    notify: z
      .boolean()
      .optional()
      .describe("also send you alone a test notification, marked as a test, when one would fire")
  },
  run: async (session, input) => {
    exclusive(input)
    const draft = [input.name, input.scopeId, input.payload, input.template, input.params]
    if (input.automationId !== undefined && draft.some((field) => field !== undefined)) {
      throw new CliError(
        "a saved automation is tested as saved: drop name, scopeId, payload, template and params, or drop automationId to test a draft"
      )
    }
    if (
      input.automationId === undefined &&
      input.payload === undefined &&
      input.template === undefined
    ) {
      throw new CliError("one of automationId, payload or template is required")
    }
    const reading = {
      ...(input.deviceId === undefined ? {} : { deviceId: input.deviceId }),
      ...(input.sample === undefined ? {} : { sample: input.sample }),
      ...(input.notify === undefined ? {} : { notify: input.notify })
    }
    const teamId = await session.teamId()
    const api = session.client.api(AutomationsApi)
    if (input.automationId !== undefined) {
      const { data } = await api.testAutomation({
        teamId,
        automationId: input.automationId,
        testAutomationRequest: reading
      })
      return data
    }
    const payload = input.payload === undefined ? undefined : automationPayload(input.payload)
    const { data } = await api.testDraftAutomation({
      teamId,
      testDraftAutomationRequest: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.scopeId === undefined ? {} : { scopeId: input.scopeId }),
        ...(payload === undefined ? {} : { payload }),
        ...(input.template === undefined ? {} : { template: input.template }),
        ...(input.params === undefined ? {} : { params: input.params }),
        ...reading
      }
    })
    return data
  }
})

/** Lists the team's template catalogue, or the part a device's declared capabilities allow. */
export const listAutomationTemplates = defineTool({
  name: "list_automation_templates",
  description:
    "List the automation template catalogue. Without deviceId, the team's whole catalogue: each template's needs (a reading to watch, a device to command, a schedule or a webhook), whether any of the team's devices can use it, and which. With deviceId, only the templates that device declared it can run.",
  mutating: false,
  operations: ["listAutomationTemplates", "listDeviceAutomationTemplates"],
  input: {
    deviceId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "id of a device whose declared capabilities filter the catalogue; omit for the team's"
      )
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const api = session.client.api(AutomationsApi)
    if (input.deviceId === undefined) {
      const { data } = await api.listAutomationTemplates({ teamId })
      return data
    }
    const { data } = await api.listDeviceAutomationTemplates({ teamId, deviceId: input.deviceId })
    return data
  }
})

/** Fires an automation's webhook trigger, authenticated by its trigger secret. */
export const triggerAutomation = defineTool({
  name: "trigger_automation",
  description: "Fire an automation's webhook trigger, authenticated by its trigger secret.",
  mutating: true,
  operations: ["triggerAutomation"],
  input: {
    secret: z.string().min(1).describe("webhook trigger secret for the automation"),
    context: params("optional context object passed to the chain"),
    ...dryRunInput
  },
  run: async (session, input) => {
    const context = input.context ?? {}
    // The trigger route authenticates with the trigger secret, not the member API token.
    const response = await session.client
      .api(AutomationsApi)
      .triggerAutomationRaw(
        Object.keys(context).length === 0 ? {} : { body: context },
        async ({ init }) =>
          Promise.resolve({
            headers: { ...init.headers, Authorization: `Bearer ${input.secret}` }
          })
      )
    // Read raw: the run id moved from `data.runId` (and a top-level copy) to `data.id`, and the
    // typed model keeps only `runId`, so either platform shape gives the same answer.
    const body = (await response.raw.json()) as {
      runId?: string
      data?: { id?: string; runId?: string }
    }
    return { id: body.data?.id ?? body.data?.runId ?? body.runId }
  }
})

/** Creates a webhook trigger secret for an automation; it is returned once. */
export const createAutomationTriggerSecret = defineTool({
  name: "create_automation_trigger_secret",
  description:
    "Create a webhook trigger secret for an automation. The URL and secret are returned once.",
  mutating: true,
  operations: ["createAutomationTriggerSecret"],
  input: { automationId: automationId("to create a trigger secret for"), ...dryRunInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(AutomationsApi)
      .createAutomationTriggerSecret({ teamId, automationId: input.automationId })
    return data
  }
})

/** Automation tools. */
export const automationTools: readonly Tool[] = [
  listAutomations,
  createAutomation,
  getAutomation,
  updateAutomation,
  deleteAutomation,
  runAutomation,
  listAutomationRuns,
  getAutomationRun,
  redeliverWebhook,
  testAutomation,
  listAutomationTemplates,
  triggerAutomation,
  createAutomationTriggerSecret
]

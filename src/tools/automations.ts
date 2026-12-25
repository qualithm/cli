import { AutomationsApi } from "@qualithm/platform"
import { z } from "zod"

import { CliError } from "../envelope.ts"
import { textsOf } from "../text.ts"
import { automationPayload } from "./definition.ts"
import { defineTool, dryRunInput, pageInput, type Tool } from "./tool.ts"

const texts = textsOf("messages-tools")
const inputs = textsOf("messages-tool-inputs")

const automationId = (description: string): z.ZodString => z.string().min(1).describe(description)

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
    throw new CliError(texts["payload-and-template"])
  }
}

/** Lists the team's automations. */
export const listAutomations = defineTool({
  name: "list_automations",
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
  mutating: true,
  operations: ["createAutomation"],
  input: {
    name: z.string().min(1).describe(inputs["create-automation-name"]),
    scopeId: scopeId(inputs["create-automation-scope-id"]),
    payload: payload(inputs["create-automation-payload"]),
    template: z.string().min(1).optional().describe(inputs["create-automation-template"]),
    params: params(inputs["create-automation-params"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    exclusive(input)
    if (input.payload === undefined && input.template === undefined) {
      throw new CliError(texts["payload-or-template-missing"])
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
  mutating: false,
  operations: ["getAutomation"],
  input: { automationId: automationId(inputs["get-automation-automation-id"]) },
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
  mutating: true,
  operations: ["updateAutomation"],
  input: {
    automationId: automationId(inputs["update-automation-automation-id"]),
    name: z.string().min(1).optional().describe(inputs["update-automation-name"]),
    enabled: z.boolean().optional().describe(inputs["update-automation-enabled"]),
    scopeId: scopeId(inputs["update-automation-scope-id"]),
    payload: payload(inputs["update-automation-payload"]),
    template: z.string().min(1).optional().describe(inputs["update-automation-template"]),
    params: params(inputs["update-automation-params"]),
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
  mutating: true,
  operations: ["deleteAutomation"],
  input: { automationId: automationId(inputs["delete-automation-automation-id"]), ...dryRunInput },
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
  mutating: true,
  operations: ["createAutomationRun"],
  input: { automationId: automationId(inputs["run-automation-automation-id"]), ...dryRunInput },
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
  mutating: false,
  operations: ["listAutomationRuns"],
  input: { automationId: automationId(inputs["list-automation-runs-automation-id"]), ...pageInput },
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
  mutating: false,
  operations: ["getAutomationRun"],
  input: {
    automationId: automationId(inputs["id-of-the-automation-the-run-belongs-to"]),
    runId: z.string().min(1).describe(inputs["get-automation-run-run-id"])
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
  mutating: true,
  operations: ["createWebhookDelivery"],
  input: {
    automationId: automationId(inputs["id-of-the-automation-the-run-belongs-to"]),
    runId: z.string().min(1).describe(inputs["redeliver-webhook-run-id"]),
    stepIndex: z.number().int().min(0).describe(inputs["redeliver-webhook-step-index"]),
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
    metrics: z.record(z.string(), z.number()).optional().describe(inputs["sample-metrics"]),
    topic: z.string().min(1).optional().describe(inputs["sample-topic"]),
    state: z.enum(["online", "offline"]).optional().describe(inputs["sample-state"])
  })
  .optional()
  .describe(inputs.sample)

/** Tests a saved automation, or a draft, against a device's latest reading or a sample. */
export const testAutomation = defineTool({
  name: "test_automation",
  mutating: false,
  operations: ["testAutomation", "testDraftAutomation"],
  input: {
    automationId: z.string().min(1).optional().describe(inputs["test-automation-automation-id"]),
    name: z.string().min(1).optional().describe(inputs["test-automation-name"]),
    scopeId: scopeId(inputs["test-automation-scope-id"]),
    payload: payload(inputs["test-automation-payload"]),
    template: z.string().min(1).optional().describe(inputs["test-automation-template"]),
    params: params(inputs["test-automation-params"]),
    deviceId: z.string().min(1).optional().describe(inputs["test-automation-device-id"]),
    sample,
    notify: z.boolean().optional().describe(inputs["test-automation-notify"])
  },
  run: async (session, input) => {
    exclusive(input)
    const draft = [input.name, input.scopeId, input.payload, input.template, input.params]
    if (input.automationId !== undefined && draft.some((field) => field !== undefined)) {
      throw new CliError(texts["saved-automation-with-draft"])
    }
    if (
      input.automationId === undefined &&
      input.payload === undefined &&
      input.template === undefined
    ) {
      throw new CliError(texts["automation-to-test-missing"])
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
  mutating: false,
  operations: ["listAutomationTemplates", "listDeviceAutomationTemplates"],
  input: {
    deviceId: z.string().min(1).optional().describe(inputs["list-automation-templates-device-id"])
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
  mutating: true,
  operations: ["triggerAutomation"],
  input: {
    secret: z.string().min(1).describe(inputs["trigger-automation-secret"]),
    context: params(inputs["trigger-automation-context"]),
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
  mutating: true,
  operations: ["createAutomationTriggerSecret"],
  input: {
    automationId: automationId(inputs["create-automation-trigger-secret-automation-id"]),
    ...dryRunInput
  },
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

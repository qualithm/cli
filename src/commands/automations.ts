import type {
  Automation,
  AutomationPage,
  AutomationRun,
  AutomationRunStep,
  AutomationTest,
  AutomationTriggerSecret,
  CreateAutomationRunResponseData,
  TeamAutomationTemplate
} from "@qualithm/platform"

import { CliError } from "../envelope.ts"
import { appLink, nextSteps, toRun } from "../next.ts"
import { dash, table, when, yesNo } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import {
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
  updateAutomation
} from "../tools/automations.ts"
import type { Decision } from "../tools/receipt.ts"
import {
  type Command,
  intOption,
  PAGE_OPTIONS,
  pageArgs,
  type ParsedArgs,
  readDocumentArg,
  requireOption,
  requirePositional,
  seeOne,
  stringOption
} from "./command.ts"
import { decisionLines } from "./devices.ts"

const texts = textsOf("messages-commands")

type RunWithDecisions = AutomationRun & { decisions?: Decision[] }

/**
 * @param steps - a run's steps
 * @returns the steps as a table, or nothing when the run has none
 */
function stepLines(steps: readonly AutomationRunStep[]): string {
  if (steps.length === 0) {
    return ""
  }
  return `\n${table([
    ["STEP", "KIND", "TYPE", "OUTCOME", "ERROR"],
    ...steps.map((step) => [
      String(step.index),
      step.kind,
      dash(step.type),
      step.outcome,
      dash(step.error)
    ])
  ])}`
}

const automationLink = (app: string | undefined, id: string): string | undefined =>
  appLink(app, "automations", id)

const automationInput = ({ positionals }: ParsedArgs): { automationId: string } => ({
  automationId: requirePositional(positionals, 0, texts["automation-id"])
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const DEFINITION_OPTIONS = {
  name: { type: "string" },
  scope: { type: "string" },
  file: { type: "string" },
  template: { type: "string" },
  params: { type: "string" }
} as const

/** What an automation does, from its flags: a trigger and chain in a file, or a template. */
function definition(values: ParsedArgs["values"]): Record<string, unknown> {
  const path = stringOption(values, "file")
  const template = stringOption(values, "template")
  const raw = stringOption(values, "params")
  if (path !== undefined && template !== undefined) {
    throw new CliError(fillText(texts["flags-conflict"], { first: "--file", second: "--template" }))
  }
  const payload = path === undefined ? undefined : readDocumentArg(path, "automation")
  if (path !== undefined && !isRecord(payload)) {
    throw new CliError(fillText(texts["automation-file-shape"], { path }))
  }
  let params: unknown
  if (raw !== undefined) {
    try {
      params = JSON.parse(raw)
    } catch {
      params = undefined
    }
    if (!isRecord(params)) {
      throw new CliError(texts["params-invalid"])
    }
  }
  return { scopeId: stringOption(values, "scope"), payload, template, params }
}

function enabledOption(values: ParsedArgs["values"]): boolean | undefined {
  if (values.enable === true && values.disable === true) {
    throw new CliError(
      fillText(texts["flags-conflict"], { first: "--enable", second: "--disable" })
    )
  }
  return values.enable === true ? true : values.disable === true ? false : undefined
}

/** `qualithm automation …`: list, show, create, change, start and delete automations, their run history and outcomes, webhook redelivery, a test against a reading, and the template catalogue. */
export const automationCommands: readonly Command[] = [
  {
    path: ["automation", "list"],
    aliases: ["ls"],
    tool: listAutomations,
    options: PAGE_OPTIONS,
    toInput: ({ values }) => pageArgs(values),
    human: (data: unknown): string => {
      const { items } = data as AutomationPage
      return (
        table([
          ["ID", "NAME", "SCOPE", "ENABLED", "TRIGGER"],
          ...items.map((a) => [
            a.id,
            a.name,
            dash(a.scopeName),
            yesNo(a.enabled),
            a.payload.trigger.type
          ])
        ]) + seeOne("automation", items)
      )
    }
  },
  {
    path: ["automation", "get"],
    aliases: ["show"],
    tool: getAutomation,
    options: {},
    toInput: automationInput,
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const automation = data as Automation
      const { trigger, chain } = automation.payload
      return `${table([
        ["id", automation.id],
        ["name", automation.name],
        ["scope", dash(automation.scopeName)],
        ["enabled", yesNo(automation.enabled)],
        ["updatedAt", when(automation.updatedAt)]
      ])}\n${table([
        ["STEP", "TYPE", "SETTINGS"],
        ["trigger", trigger.type, JSON.stringify(trigger.config)],
        ...chain.map((step) => [
          step.kind,
          "type" in step ? step.type : "-",
          JSON.stringify(step.config)
        ])
      ])}${nextSteps(
        [texts["open-it"], automationLink(app, automation.id)],
        [texts["see-runs"], toRun("automation", "runs", automation.id)]
      )}`
    }
  },
  {
    path: ["automation", "create"],
    aliases: ["new"],
    tool: createAutomation,
    options: DEFINITION_OPTIONS,
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const name = requireOption(values, "name")
      const { payload, template, ...rest } = definition(values)
      if (payload === undefined && template === undefined) {
        throw new CliError(texts["automation-definition-missing"])
      }
      return { name, payload, template, ...rest }
    },
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const { id, name } = data as Automation
      return `${fillText(texts["automation-created"], { id, name })}\n${nextSteps(
        [texts["open-it"], automationLink(app, id)],
        [texts["test-it"], toRun("automation", "test", id)]
      )}`
    }
  },
  {
    path: ["automation", "update"],
    aliases: ["patch"],
    tool: updateAutomation,
    options: { ...DEFINITION_OPTIONS, enable: { type: "boolean" }, disable: { type: "boolean" } },
    toInput: (args: ParsedArgs): Record<string, unknown> => {
      const change = {
        name: stringOption(args.values, "name"),
        enabled: enabledOption(args.values),
        ...definition(args.values)
      }
      if (Object.values(change).every((value) => value === undefined)) {
        throw new CliError(texts["automation-change-missing"])
      }
      return { ...automationInput(args), ...change }
    },
    human: (_data: unknown, input: Record<string, unknown>, app?: string): string => {
      const id = String(input.automationId)
      return `${fillText(texts["automation-updated"], { id })}\n${nextSteps(
        [texts["open-it"], automationLink(app, id)],
        [texts["test-it"], toRun("automation", "test", id)]
      )}`
    }
  },
  {
    path: ["automation", "delete"],
    aliases: ["rm"],
    tool: deleteAutomation,
    deletes: {
      look: getAutomation,
      warning: (name) => fillText(texts["delete-automation"], { name })
    },
    options: {},
    toInput: automationInput,
    human: (_data, input) =>
      `${fillText(texts["automation-deleted"], { id: String(input.automationId) })}\n`
  },
  {
    path: ["automation", "start"],
    tool: runAutomation,
    options: {},
    toInput: automationInput,
    human: (data: unknown, input: Record<string, unknown>): string => {
      const run = data as CreateAutomationRunResponseData
      const id = String(input.automationId)
      return `${fillText(texts["automation-started"], { id, run: run.id, status: run.status })}\n${nextSteps(
        [texts["see-outcome"], toRun("automation", "run", id, run.id)]
      )}`
    }
  },
  {
    path: ["automation", "trigger-secret"],
    tool: createAutomationTriggerSecret,
    options: {},
    toInput: automationInput,
    human: (data: unknown): string => {
      const { url, secret } = data as AutomationTriggerSecret
      return (
        `${fillText(texts["trigger-url"], { url })}\n` +
        `${fillText(texts["secret-shown-once"], { secret })}\n` +
        `${texts["trigger-secret-replaced"]}\n`
      )
    }
  },
  {
    path: ["automation", "runs"],
    tool: listAutomationRuns,
    options: { cursor: { type: "string" }, limit: { type: "string" } },
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => ({
      automationId: requirePositional(positionals, 0, texts["automation-id"]),
      cursor: stringOption(values, "cursor"),
      limit: intOption(values, "limit")
    }),
    human: (data: unknown): string => {
      const runs = (data as { items: RunWithDecisions[] }).items
      return (
        table([
          ["ID", "OUTCOME", "TRIGGER", "TRIGGERED"],
          ...runs.map((run) => [run.id, run.status, run.triggerType, when(run.triggeredAt)])
        ]) +
        runs
          .map((run) => decisionLines(run, fillText(texts["decided-for-run"], { id: run.id })))
          .join("")
      )
    }
  },
  {
    path: ["automation", "run"],
    tool: getAutomationRun,
    options: {},
    toInput: ({ positionals }: ParsedArgs): Record<string, unknown> => ({
      automationId: requirePositional(positionals, 0, texts["automation-id"]),
      runId: requirePositional(positionals, 1, texts["run-id"])
    }),
    human: (data: unknown, input: Record<string, unknown>, app?: string): string => {
      const run = data as RunWithDecisions
      return (
        table([
          ["id", run.id],
          ["outcome", run.status],
          ["trigger", run.triggerType],
          ["triggeredAt", when(run.triggeredAt)],
          ["executedAt", when(run.executedAt)],
          ["lastError", dash(run.lastError)]
        ]) +
        stepLines(run.steps) +
        decisionLines(run, fillText(texts["decided-for-run"], { id: run.id })) +
        nextSteps(
          [texts["open-it"], automationLink(app, String(input.automationId))],
          [texts["see-runs"], toRun("automation", "runs", String(input.automationId))]
        )
      )
    }
  },
  {
    path: ["automation", "redeliver"],
    tool: redeliverWebhook,
    options: { step: { type: "string" } },
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => {
      const stepIndex = intOption(values, "step")
      if (stepIndex === undefined) {
        throw new CliError(fillText(texts["argument-missing"], { argument: "--step" }))
      }
      return {
        automationId: requirePositional(positionals, 0, texts["automation-id"]),
        runId: requirePositional(positionals, 1, texts["run-id"]),
        stepIndex
      }
    },
    human: (data: unknown, input: Record<string, unknown>): string => {
      const step = data as AutomationRunStep
      return `${fillText(texts["webhook-step-resent"], { step: String(step.index), run: String(input.runId), outcome: step.outcome })}\n`
    }
  },
  {
    path: ["automation", "test"],
    tool: testAutomation,
    options: { device: { type: "string" } },
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => ({
      automationId: requirePositional(positionals, 0, texts["automation-id"]),
      deviceId: stringOption(values, "device")
    }),
    human: (data: unknown): string => {
      const test = data as AutomationTest
      const verdict = test.matched
        ? texts["would-fire"]
        : test.reason === undefined
          ? texts["would-not-fire"]
          : fillText(texts["would-not-fire-because"], { reason: test.reason.replace(/_/g, " ") })
      const compared =
        test.compared.length === 0
          ? ""
          : `\n${table([
              ["METRIC", "OP", "EXPECTED", "ACTUAL", "PASSED"],
              ...test.compared.map((c) => [
                c.metric,
                c.op,
                String(c.expected),
                c.actual === null ? "-" : String(c.actual),
                c.passed ? "yes" : "no"
              ])
            ])}`
      const actions =
        test.actions.length === 0
          ? ""
          : `\n${table([["ACTION"], ...test.actions.map((a) => [a.type])])}`
      return `${verdict}\n${compared}${actions}${decisionLines(test, texts["decided-for-test"])}`
    }
  },
  {
    path: ["automation", "templates"],
    tool: listAutomationTemplates,
    options: { device: { type: "string" } },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => ({
      deviceId: stringOption(values, "device")
    }),
    human: (data: unknown): string => {
      // A device's list carries no needs or devices: only the team's catalogue does.
      const templates = data as (Pick<TeamAutomationTemplate, "id" | "name" | "trigger"> &
        Partial<TeamAutomationTemplate>)[]
      const team = templates.some((t) => t.needs !== undefined)
      return table([
        ["ID", "NAME", "TRIGGER", ...(team ? ["NEEDS", "DEVICES"] : [])],
        ...templates.map((t) => [
          t.id,
          t.name,
          t.trigger,
          ...(team
            ? [
                (t.needs ?? []).join(", "),
                t.usable === true ? String(t.devices?.length ?? 0) : texts["template-unusable"]
              ]
            : [])
        ])
      ])
    }
  }
]

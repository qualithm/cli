import type {
  AutomationRun,
  AutomationRunStep,
  AutomationTest,
  TeamAutomationTemplate
} from "@qualithm/platform"

import { CliError } from "../envelope.ts"
import { appLink, nextSteps, toRun } from "../next.ts"
import { dash, table, when } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import {
  getAutomationRun,
  listAutomationRuns,
  listAutomationTemplates,
  redeliverWebhook,
  testAutomation
} from "../tools/automations.ts"
import type { Decision } from "../tools/receipt.ts"
import {
  type Command,
  intOption,
  type ParsedArgs,
  requirePositional,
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

/** `qualithm automation …`: run history and outcomes, webhook redelivery, a test against a reading, and the template catalogue. */
export const automationCommands: readonly Command[] = [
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

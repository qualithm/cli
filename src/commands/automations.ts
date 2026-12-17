import type {
  AutomationRun,
  AutomationRunStep,
  AutomationTest,
  TeamAutomationTemplate
} from "@qualithm/platform"

import { CliError } from "../envelope.ts"
import { dash, table, when } from "../table.ts"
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

/** `qualithm automation …`: run history and outcomes, webhook redelivery, a test against a reading, and the template catalogue. */
export const automationCommands: readonly Command[] = [
  {
    path: ["automation", "runs"],
    tool: listAutomationRuns,
    options: { cursor: { type: "string" }, limit: { type: "string" } },
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => ({
      automationId: requirePositional(positionals, 0, "automation id"),
      cursor: stringOption(values, "cursor"),
      limit: intOption(values, "limit")
    }),
    human: (data: unknown): string => {
      const runs = (data as { items: RunWithDecisions[] }).items
      return (
        table([
          ["ID", "OUTCOME", "TRIGGER", "TRIGGERED"],
          ...runs.map((run) => [run.id, run.status, run.triggerType, when(run.triggeredAt)])
        ]) + runs.map((run) => decisionLines(run, `Decided for run ${run.id}`)).join("")
      )
    }
  },
  {
    path: ["automation", "run"],
    tool: getAutomationRun,
    options: {},
    toInput: ({ positionals }: ParsedArgs): Record<string, unknown> => ({
      automationId: requirePositional(positionals, 0, "automation id"),
      runId: requirePositional(positionals, 1, "run id")
    }),
    human: (data: unknown): string => {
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
        decisionLines(run, `Decided for run ${run.id}`)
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
        throw new CliError("--step is required")
      }
      return {
        automationId: requirePositional(positionals, 0, "automation id"),
        runId: requirePositional(positionals, 1, "run id"),
        stepIndex
      }
    },
    human: (data: unknown, input: Record<string, unknown>): string => {
      const step = data as AutomationRunStep
      return `webhook step ${String(step.index)} of run ${String(input.runId)} sent again: ${step.outcome}\n`
    }
  },
  {
    path: ["automation", "test"],
    tool: testAutomation,
    options: { device: { type: "string" } },
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => ({
      automationId: requirePositional(positionals, 0, "automation id"),
      deviceId: stringOption(values, "device")
    }),
    human: (data: unknown): string => {
      const test = data as AutomationTest
      const reason = test.reason === undefined ? "" : `: ${test.reason.replace(/_/g, " ")}`
      const verdict = test.matched ? "Would fire" : `Would not fire${reason}`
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
      return `${verdict}\n${compared}${actions}${decisionLines(test, "Decided for this test")}`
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
                t.usable === true ? String(t.devices?.length ?? 0) : "none can use it"
              ]
            : [])
        ])
      ])
    }
  }
]

import type { AutomationRun, AutomationTest } from "@qualithm/platform"

import { table, when } from "../table.ts"
import { listAutomationRuns, testAutomation } from "../tools/automations.ts"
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

/** `qualithm automation …`: an automation's run history, and a test against a reading. */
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
  }
]

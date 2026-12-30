import type { AuditEventPage, Usage } from "@qualithm/platform"

import { nextSteps, toRun } from "../next.ts"
import { dash, table, when } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import { getAuditLog, getUsage, type StreamedEvent, streamEvents } from "../tools/observability.ts"
import { type Command, intOption, PAGE_OPTIONS, pageArgs, type ParsedArgs } from "./command.ts"

const texts = textsOf("messages-commands")

function outOf(used: number, limit: number): string {
  return fillText(texts["used-of-limit"], { used, limit })
}

/** `qualithm usage …`: what the team has used of its plan. */
export const usageCommands: readonly Command[] = [
  {
    path: ["usage", "get"],
    aliases: ["show"],
    tool: getUsage,
    options: {},
    toInput: () => ({}),
    human: (data: unknown): string => {
      const usage = data as Usage
      const { connectedDevices: connected } = usage
      return (
        table([
          ["plan", usage.tier],
          ["month", usage.month],
          ["events", outOf(usage.usage.events.used, usage.usage.events.limit)],
          ["automations", outOf(usage.usage.automations.used, usage.usage.automations.limit)],
          ["devices", String(usage.deviceTotal)],
          ["connected", connected === null ? "-" : outOf(connected.connected, connected.limit)],
          ["scopes", String(usage.scopeTotal)]
        ]) + nextSteps([texts["see-billing"], toRun("billing", "get")])
      )
    }
  }
]

/** `qualithm activity …`: who changed what in the team. */
export const activityCommands: readonly Command[] = [
  {
    path: ["activity", "list"],
    aliases: ["ls"],
    tool: getAuditLog,
    options: PAGE_OPTIONS,
    toInput: ({ values }) => pageArgs(values),
    human: (data: unknown): string =>
      table([
        ["TIME", "ACTION", "TARGET", "BY"],
        ...(data as AuditEventPage).items.map((e) => [
          when(e.occurredAt),
          e.action,
          e.targetId,
          dash(e.actorId ?? e.actorKind)
        ])
      ])
  }
]

const MS_PER_SECOND = 1000

/** `qualithm event …`: the team's live events. */
export const eventCommands: readonly Command[] = [
  {
    path: ["event", "watch"],
    tool: streamEvents,
    options: { limit: { type: "string" }, timeout: { type: "string" } },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const timeout = intOption(values, "timeout")
      return {
        limit: intOption(values, "limit"),
        timeoutMs: timeout === undefined ? undefined : timeout * MS_PER_SECOND
      }
    },
    human: (data: unknown): string => {
      const events = data as StreamedEvent[]
      return events.length === 0
        ? `${texts["no-events"]}\n`
        : table(events.map((event) => [event.type, JSON.stringify(event.data)]))
    }
  }
]

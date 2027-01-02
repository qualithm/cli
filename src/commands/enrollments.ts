import type { Device, Enrollment, EnrollmentCode, EnrollmentPage } from "@qualithm/platform"

import { CliError } from "../envelope.ts"
import { nextSteps, toRun } from "../next.ts"
import { dash, table, when } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import { createEnrollment, listEnrollments, revokeEnrollment } from "../tools/enrollments.ts"
import { waitForEnrollment } from "../tools/waits.ts"
import {
  type Command,
  intOption,
  type ParsedArgs,
  requirePositional,
  stringOption
} from "./command.ts"
import { deviceLink } from "./devices.ts"

const texts = textsOf("messages-commands")

/** `qualithm enrollment …`: list, create and revoke one-time device claim codes, and wait for one to be used. */
export const enrollmentCommands: readonly Command[] = [
  {
    path: ["enrollment", "list"],
    aliases: ["ls"],
    tool: listEnrollments,
    options: { cursor: { type: "string" }, limit: { type: "string" } },
    toInput: ({ values }) => ({
      cursor: stringOption(values, "cursor"),
      limit: intOption(values, "limit")
    }),
    human: (data: unknown): string => {
      const page = data as EnrollmentPage
      return table([
        ["ID", "SCOPE", "LABEL", "STATUS", "EXPIRES"],
        ...page.items.map((e) => [e.id, e.scopeId, dash(e.label), e.status, when(e.expiresAt)])
      ])
    }
  },
  {
    path: ["enrollment", "create"],
    aliases: ["new"],
    tool: createEnrollment,
    options: {
      scope: { type: "string" },
      label: { type: "string" },
      "expires-minutes": { type: "string" }
    },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const scopeId = stringOption(values, "scope")
      if (scopeId === undefined) {
        throw new CliError(fillText(texts["argument-missing"], { argument: "--scope" }))
      }
      return {
        scopeId,
        label: stringOption(values, "label"),
        expiresInMinutes: intOption(values, "expires-minutes")
      }
    },
    human: (data: unknown): string => {
      const { enrollment, code, provisioningUrl } = data as EnrollmentCode
      const setup = JSON.stringify({ provisioningUrl, claimCode: code }, null, 2)
      return (
        `${fillText(texts["claim-code-created"], { id: enrollment.id, scope: enrollment.scopeId })}\n` +
        `${fillText(texts["claim-code-shown-once"], { code })}\n\n` +
        `${texts["claim-code-setup"]}\n${setup}\n${nextSteps([
          texts["wait-for-use"],
          toRun("enrollment", "wait", enrollment.id)
        ])}`
      )
    }
  },
  {
    path: ["enrollment", "revoke"],
    aliases: ["delete", "rm"],
    tool: revokeEnrollment,
    options: {},
    toInput: ({ positionals }) => ({
      enrollmentId: requirePositional(positionals, 0, texts["claim-code-id"])
    }),
    human: (_data, input) =>
      `${fillText(texts["claim-code-revoked"], { id: String(input.enrollmentId) })}\n`
  },
  {
    path: ["enrollment", "wait"],
    tool: waitForEnrollment,
    options: { timeout: { type: "string" } },
    toInput: ({ values, positionals }) => ({
      enrollmentId: requirePositional(positionals, 0, texts["claim-code-id"]),
      timeoutSeconds: intOption(values, "timeout")
    }),
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const { enrollment, device } = data as { enrollment: Enrollment; device: Device }
      return `${fillText(texts["claim-code-used"], { id: device.id, name: device.name, code: enrollment.id })}\n${nextSteps(
        [texts["open-it"], deviceLink(app, device)],
        [texts["see-it"], toRun("device", "get", device.id)]
      )}`
    }
  }
]

import type {
  Device,
  DeviceCheck,
  DeviceCommand,
  DevicePage,
  DeviceState,
  DeviceStatePage
} from "@qualithm/platform"

import { CliError } from "../envelope.ts"
import { appLink, nextSteps, toRun } from "../next.ts"
import { dash, table, when } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import { getDeviceCommand } from "../tools/device-commands.ts"
import {
  createDevice,
  deleteDevice,
  getDevice,
  listDevices,
  updateDevice
} from "../tools/devices.ts"
import type { Decision } from "../tools/receipt.ts"
import { getTeamDeviceState } from "../tools/teams.ts"
import { waitForDevice } from "../tools/waits.ts"
import {
  type Command,
  intOption,
  type ParsedArgs,
  requirePositional,
  seeOne,
  stringOption
} from "./command.ts"

const texts = textsOf("messages-commands")

/**
 * A receipt as plain lines: one per decision with its value and docs page, or nothing when there
 * is none.
 *
 * @param holder - the device as the API returns it, or a flash or deploy result
 * @param heading - what the decisions were made at
 * @returns the lines, led by a blank line and the heading
 */
export function decisionLines(
  holder: { decisions?: readonly Decision[] },
  heading: string = texts["decided-at-claim"]
): string {
  const decisions = holder.decisions ?? []
  if (decisions.length === 0) {
    return ""
  }
  return `\n${heading}\n${table(decisions.map((d) => [d.label, d.value, d.docsUrl]))}`
}

/** How each check is named, and the one thing that makes a failing one pass, as the app says it. */
export const DEVICE_CHECKS: Record<DeviceCheck["id"], { label: string; fix: string }> = {
  "credential-certificate": {
    label: texts["check-certificate"],
    fix: texts["fix-certificate"]
  },
  "key-protected": {
    label: texts["check-protected-key"],
    fix: texts["fix-protected-key"]
  },
  "firmware-signed": {
    label: texts["check-signed-firmware"],
    fix: texts["fix-signed-firmware"]
  },
  "credential-current": {
    label: texts["check-expiring-credential"],
    fix: texts["fix-expiring-credential"]
  }
}

/**
 * @param level - the device's level as the API returns it
 * @returns the level as a person reads it, or a dash when the API sent none
 */
export function levelName(level: string | undefined): string {
  return level === undefined ? "-" : `${level.charAt(0).toUpperCase()}${level.slice(1)}`
}

/**
 * The device's level and each check behind it: its name, whether it passes, the evidence, and the
 * fix for a failing one.
 *
 * @param device - the device as the API returns it
 * @returns the lines, led by a blank line and a heading, or nothing when the API sent no level
 */
export function levelLines(device: Pick<Device, "level" | "checks">): string {
  if (device.level === undefined) {
    return ""
  }
  const lines = (device.checks ?? []).map((check) => {
    const { label, fix } = DEVICE_CHECKS[check.id]
    const evidence = `${check.evidence.charAt(0).toUpperCase()}${check.evidence.slice(1)}.`
    return [label, check.pass ? "pass" : "fail", check.pass ? evidence : `${evidence} ${fix}`]
  })
  const hint = device.level === "production" ? "" : `${texts["production-needs-checks"]}\n`
  return `\n${fillText(texts["device-level"], { level: levelName(device.level) })}\n${hint}${lines.length > 0 ? table(lines) : ""}`
}

function parkedOption(values: ParsedArgs["values"]): boolean | undefined {
  if (values.park === true && values.unpark === true) {
    throw new CliError(fillText(texts["flags-conflict"], { first: "--park", second: "--unpark" }))
  }
  return values.park === true ? true : values.unpark === true ? false : undefined
}

/**
 * @param metrics - a device's latest metrics, by name
 * @returns the metrics as `name=value` pairs, or a dash when there are none
 */
export function metricsCell(metrics: Readonly<Record<string, number>>): string {
  const pairs = Object.entries(metrics).map(([name, value]) => `${name}=${String(value)}`)
  return pairs.length === 0 ? "-" : pairs.join(" ")
}

/**
 * @param app - the app's origin, if the API has one
 * @param device - the device
 * @returns the device's page in the app
 */
export function deviceLink(
  app: string | undefined,
  device: { id: string; scopeId: string }
): string | undefined {
  return appLink(app, "scopes", device.scopeId, "devices", device.id, "overview")
}

/** `qualithm device …`: list, inspect, create, update and delete devices, read their state, wait for one to come online and read a command's outcome. */
export const deviceCommands: readonly Command[] = [
  {
    path: ["device", "list"],
    aliases: ["ls"],
    tool: listDevices,
    options: { scope: { type: "string" }, cursor: { type: "string" }, limit: { type: "string" } },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => ({
      scopeId: stringOption(values, "scope"),
      cursor: stringOption(values, "cursor"),
      limit: intOption(values, "limit")
    }),
    human: (data: unknown): string => {
      const { items } = data as DevicePage
      return (
        table([
          ["ID", "NAME", "SCOPE", "LEVEL"],
          ...items.map((d) => [d.id, dash(d.name), d.scopeId, levelName(d.level)])
        ]) + seeOne("device", items)
      )
    }
  },
  {
    path: ["device", "state"],
    tool: getTeamDeviceState,
    options: { cursor: { type: "string" }, limit: { type: "string" } },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => ({
      cursor: stringOption(values, "cursor"),
      limit: intOption(values, "limit")
    }),
    human: (data: unknown): string =>
      table([
        ["ID", "SCOPE", "ONLINE", "LAST SEEN", "METRICS"],
        ...(data as DeviceStatePage).items.map((s) => [
          s.deviceId,
          s.scopeId,
          s.online ? "yes" : "no",
          when(s.lastSeenAt),
          metricsCell(s.metrics)
        ])
      ])
  },
  {
    path: ["device", "wait"],
    tool: waitForDevice,
    options: { timeout: { type: "string" } },
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => ({
      deviceId: requirePositional(positionals, 0, texts["device-id"]),
      timeoutSeconds: intOption(values, "timeout")
    }),
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const state = data as DeviceState
      return `${fillText(texts["device-online"], { id: state.deviceId, time: when(state.lastSeenAt) })}\n${nextSteps(
        [texts["open-it"], deviceLink(app, { id: state.deviceId, scopeId: state.scopeId })],
        [texts["see-it"], toRun("device", "get", state.deviceId)]
      )}`
    }
  },
  {
    path: ["device", "get"],
    aliases: ["show"],
    tool: getDevice,
    options: {},
    toInput: ({ positionals }: ParsedArgs): Record<string, unknown> => ({
      deviceId: requirePositional(positionals, 0, texts["device-id"])
    }),
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const device = data as Device & { decisions?: Decision[] }
      return (
        table([
          ["id", device.id],
          ["name", dash(device.name)],
          ["scope", device.scopeId],
          ["parkedAt", when(device.parkedAt)],
          ["parkedReason", dash(device.parkedReason)],
          ["createdAt", when(device.createdAt)]
        ]) +
        levelLines(device) +
        decisionLines(device) +
        nextSteps(
          [texts["open-it"], deviceLink(app, device)],
          [texts["see-readings"], toRun("device", "state")]
        )
      )
    }
  },
  {
    path: ["device", "command"],
    tool: getDeviceCommand,
    options: {},
    toInput: ({ positionals }: ParsedArgs): Record<string, unknown> => ({
      deviceId: requirePositional(positionals, 0, texts["device-id"]),
      commandId: requirePositional(positionals, 1, texts["command-id"])
    }),
    human: (data: unknown): string => {
      const command = data as DeviceCommand
      return (
        table([
          ["id", command.id],
          ["device", command.deviceId],
          ["topic", command.topic],
          ["source", command.source],
          ["outcome", command.status],
          ["lastError", dash(command.lastError)],
          ["enqueuedAt", when(command.enqueuedAt)],
          ["expiresAt", when(command.expiresAt)],
          ["settledAt", when(command.settledAt)]
        ]) + nextSteps([texts["see-device"], toRun("device", "get", command.deviceId)])
      )
    }
  },
  {
    path: ["device", "create"],
    aliases: ["new"],
    tool: createDevice,
    options: { scope: { type: "string" } },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const scopeId = stringOption(values, "scope")
      if (scopeId === undefined) {
        throw new CliError(fillText(texts["argument-missing"], { argument: "--scope" }))
      }
      return { scopeId }
    },
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const device = data as Device
      return `${fillText(texts["device-created"], { id: device.id, name: device.name, scope: device.scopeId })}\n${nextSteps(
        [texts["open-it"], deviceLink(app, device)],
        [texts["give-key"], toRun("credential", "create", "--device", device.id)]
      )}`
    }
  },
  {
    path: ["device", "update"],
    aliases: ["patch"],
    tool: updateDevice,
    options: {
      name: { type: "string" },
      scope: { type: "string" },
      park: { type: "boolean" },
      unpark: { type: "boolean" }
    },
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => {
      const deviceId = requirePositional(positionals, 0, texts["device-id"])
      const input = {
        deviceId,
        name: stringOption(values, "name"),
        scopeId: stringOption(values, "scope"),
        parked: parkedOption(values)
      }
      if (input.name === undefined && input.scopeId === undefined && input.parked === undefined) {
        throw new CliError(texts["device-change-missing"])
      }
      return input
    },
    human: (_data, input) =>
      `${fillText(texts["device-updated"], { id: String(input.deviceId) })}\n${nextSteps([
        texts["see-it"],
        toRun("device", "get", String(input.deviceId))
      ])}`
  },
  {
    path: ["device", "delete"],
    aliases: ["rm"],
    tool: deleteDevice,
    options: {},
    toInput: ({ positionals }: ParsedArgs): Record<string, unknown> => ({
      deviceId: requirePositional(positionals, 0, texts["device-id"])
    }),
    human: (_data, input) =>
      `${fillText(texts["device-deleted"], { id: String(input.deviceId) })}\n`
  }
]

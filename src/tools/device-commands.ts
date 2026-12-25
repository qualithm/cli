import { CapabilitiesApi, CommandsApi } from "@qualithm/platform"
import { z } from "zod"

import { textsOf } from "../text.ts"
import { defineTool, dryRunInput, pageInput, type Tool } from "./tool.ts"

const inputs = textsOf("messages-tool-inputs")

/** Lists command deliveries for a device. */
export const listDeviceCommands = defineTool({
  name: "list_device_commands",
  mutating: false,
  operations: ["listDeviceCommands"],
  input: {
    deviceId: z.string().min(1).describe(inputs["list-device-commands-device-id"]),
    ...pageInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(CommandsApi).listDeviceCommands({ teamId, ...input })
    return data
  }
})

/** Fetches one command sent to a device, with its outcome. */
export const getDeviceCommand = defineTool({
  name: "get_device_command",
  mutating: false,
  operations: ["getDeviceCommand"],
  input: {
    deviceId: z.string().min(1).describe(inputs["get-device-command-device-id"]),
    commandId: z.string().min(1).describe(inputs["get-device-command-command-id"])
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(CommandsApi)
      .getDeviceCommand({ teamId, deviceId: input.deviceId, commandId: input.commandId })
    return data
  }
})

/** Queues a command for a device; a retried send with the same dedupKey commands it once. */
export const sendDeviceCommand = defineTool({
  name: "send_device_command",
  mutating: true,
  operations: ["createDeviceCommand"],
  input: {
    deviceId: z.string().min(1).describe(inputs["send-device-command-device-id"]),
    capability: z.string().min(1).describe(inputs["send-device-command-capability"]),
    value: z.unknown().optional().describe(inputs["send-device-command-value"]),
    dedupKey: z.string().min(1).describe(inputs["send-device-command-dedup-key"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const { deviceId, capability, value, dedupKey } = input
    const teamId = await session.teamId()
    const { data } = await session.client.api(CommandsApi).createDeviceCommand({
      teamId,
      deviceId,
      createDeviceCommandRequest: {
        capability,
        dedupKey,
        ...(value === undefined ? {} : { value })
      }
    })
    return data
  }
})

/** Lists the capabilities a device declared when it connected. */
export const getDeviceCapabilities = defineTool({
  name: "get_device_capabilities",
  mutating: false,
  operations: ["listDeviceCapabilities"],
  input: { deviceId: z.string().min(1).describe(inputs["get-device-capabilities-device-id"]) },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(CapabilitiesApi)
      .listDeviceCapabilities({ teamId, deviceId: input.deviceId })
    return data
  }
})

/** Device command tools: send commands and read capabilities. */
export const deviceCommandTools: readonly Tool[] = [
  listDeviceCommands,
  getDeviceCommand,
  sendDeviceCommand,
  getDeviceCapabilities
]

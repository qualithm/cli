import { DevicesApi, ScopesApi } from "@qualithm/platform"
import { z } from "zod"

import { CliError } from "../envelope.ts"
import { textsOf } from "../text.ts"
import { defineTool, dryRunInput, pageInput } from "./tool.ts"

const texts = textsOf("messages-tools")
const inputs = textsOf("messages-tool-inputs")

/** Lists the team's devices, optionally only one scope's and the scopes under it. */
export const listDevices = defineTool({
  name: "list_devices",
  mutating: false,
  operations: ["listDevices", "listScopeDevices"],
  input: {
    scopeId: z.string().min(1).optional().describe(inputs["list-devices-scope-id"]),
    ...pageInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { scopeId, ...page } = input
    if (scopeId !== undefined) {
      const { data } = await session.client
        .api(ScopesApi)
        .listScopeDevices({ teamId, scopeId, ...page })
      return data
    }
    const { data } = await session.client.api(DevicesApi).listDevices({ teamId, ...page })
    return data
  }
})

/** Fetches one device. */
export const getDevice = defineTool({
  name: "get_device",
  mutating: false,
  operations: ["getDevice"],
  input: { deviceId: z.string().min(1).describe(inputs["get-device-device-id"]) },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(DevicesApi)
      .getDevice({ teamId, deviceId: input.deviceId })
    return data
  }
})

/** Creates a device in a scope. */
export const createDevice = defineTool({
  name: "create_device",
  mutating: true,
  operations: ["createDevice"],
  input: {
    scopeId: z.string().min(1).describe(inputs["create-device-scope-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(DevicesApi)
      .createDevice({ teamId, createDeviceRequest: { scopeId: input.scopeId } })
    return data
  }
})

/** Renames a device, moves it to another scope, or parks or unparks it. */
export const updateDevice = defineTool({
  name: "update_device",
  mutating: true,
  operations: ["updateDevice"],
  input: {
    deviceId: z.string().min(1).describe(inputs["update-device-device-id"]),
    name: z.string().min(1).optional().describe(inputs["update-device-name"]),
    scopeId: z.string().min(1).optional().describe(inputs["update-device-scope-id"]),
    parked: z.boolean().optional().describe(inputs["update-device-parked"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const { deviceId, name, scopeId, parked } = input
    if (name === undefined && scopeId === undefined && parked === undefined) {
      throw new CliError(texts["device-change-missing"])
    }
    const teamId = await session.teamId()
    await session.client.api(DevicesApi).updateDevice({
      teamId,
      deviceId,
      updateDeviceRequest: {
        ...(name === undefined ? {} : { name }),
        ...(scopeId === undefined ? {} : { scopeId }),
        ...(parked === undefined ? {} : { parked })
      }
    })
    return undefined
  }
})

/** Deletes a device. */
export const deleteDevice = defineTool({
  name: "delete_device",
  mutating: true,
  operations: ["deleteDevice"],
  input: {
    deviceId: z.string().min(1).describe(inputs["delete-device-device-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client.api(DevicesApi).deleteDevice({ teamId, deviceId: input.deviceId })
    return undefined
  }
})

import {
  AccountApi,
  CapabilitiesApi,
  ListCapabilitiesTypeEnum,
  RolesApi,
  ZonesApi
} from "@qualithm/platform"
import { z } from "zod"

import { CliError } from "../envelope.ts"
import { textsOf } from "../text.ts"
import { defineTool, dryRunInput, pageInput, type Tool } from "./tool.ts"

const texts = textsOf("messages-tools")
const inputs = textsOf("messages-tool-inputs")

const capabilityTypes = Object.values(ListCapabilitiesTypeEnum) as [
  ListCapabilitiesTypeEnum,
  ...ListCapabilitiesTypeEnum[]
]

/** Reads the caller's account. */
export const getAccount = defineTool({
  name: "get_account",
  mutating: false,
  operations: ["getAccount"],
  input: {},
  run: async (session) => {
    const { data } = await session.client.api(AccountApi).getAccount()
    return data
  }
})

/** Lists device capabilities across the team. */
export const listCapabilities = defineTool({
  name: "list_capabilities",
  mutating: false,
  operations: ["listCapabilities"],
  input: {
    ...pageInput,
    type: z.enum(capabilityTypes).optional().describe(inputs["list-capabilities-type"]),
    tag: z.string().min(1).optional().describe(inputs["list-capabilities-tag"]),
    key: z.string().min(1).optional().describe(inputs["list-capabilities-key"])
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(CapabilitiesApi)
      .listCapabilities({ teamId, ...input })
    return data
  }
})

/** Renames or retags a capability. */
export const updateCapability = defineTool({
  name: "update_capability",
  mutating: true,
  operations: ["updateCapability"],
  input: {
    capabilityId: z.string().min(1).describe(inputs["update-capability-capability-id"]),
    name: z.string().min(1).nullable().optional().describe(inputs["update-capability-name"]),
    tags: z.array(z.string().min(1)).optional().describe(inputs["update-capability-tags"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const { capabilityId, name, tags } = input
    if (name === undefined && tags === undefined) {
      throw new CliError(texts["capability-change-missing"])
    }
    const teamId = await session.teamId()
    const { data } = await session.client.api(CapabilitiesApi).updateCapability({
      teamId,
      capabilityId,
      updateCapabilityRequest: {
        ...(name === undefined ? {} : { name }),
        ...(tags === undefined ? {} : { tags })
      }
    })
    return data
  }
})

/** Lists the caller's team role assignments. */
export const listRoles = defineTool({
  name: "list_roles",
  mutating: false,
  operations: ["listRoles"],
  input: { ...pageInput },
  run: async (session, input) => {
    const { data } = await session.client.api(RolesApi).listRoles(input)
    return data
  }
})

/** Reads the caller's notification preferences. */
export const getCommunicationPreferences = defineTool({
  name: "get_communication_preferences",
  mutating: false,
  operations: ["getCommunicationPreferences"],
  input: {},
  run: async (session) => {
    const { data } = await session.client.api(AccountApi).getCommunicationPreferences()
    return data
  }
})

/** Lists the environment's device zones. */
export const listZones = defineTool({
  name: "list_zones",
  mutating: false,
  operations: ["listZones"],
  input: {},
  run: async (session) => {
    const { data } = await session.client.api(ZonesApi).listZones()
    return data
  }
})

/** Workspace tools: account, roles, capabilities and zones. */
export const workspaceTools: readonly Tool[] = [
  getAccount,
  listCapabilities,
  updateCapability,
  listRoles,
  getCommunicationPreferences,
  listZones
]

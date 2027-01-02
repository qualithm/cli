import { ScopesApi, ZoneId } from "@qualithm/platform"
import { z } from "zod"

import { CliError } from "../envelope.ts"
import { textsOf } from "../text.ts"
import { defineTool, dryRunInput, pageInput } from "./tool.ts"

const texts = textsOf("messages-tools")
const inputs = textsOf("messages-tool-inputs")

const zone = z.enum(Object.values(ZoneId) as [ZoneId, ...ZoneId[]])

/** Lists the team's scopes, optionally only one zone's or one parent's children. */
export const listScopes = defineTool({
  name: "list_scopes",
  mutating: false,
  operations: ["listScopes"],
  input: {
    zone: zone.optional().describe(inputs["list-scopes-zone"]),
    parentId: z.string().min(1).optional().describe(inputs["list-scopes-parent-id"]),
    ...pageInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(ScopesApi).listScopes({ teamId, ...input })
    return data
  }
})

/** Fetches one scope. */
export const getScope = defineTool({
  name: "get_scope",
  mutating: false,
  operations: ["getScope"],
  input: { scopeId: z.string().min(1).describe(inputs["get-scope-scope-id"]) },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(ScopesApi)
      .getScope({ teamId, scopeId: input.scopeId })
    return data
  }
})

/** Creates a top-level scope, in the nearest open zone unless one is named, or a child scope under a parent. */
export const createScope = defineTool({
  name: "create_scope",
  mutating: true,
  operations: ["createScope"],
  input: {
    name: z.string().min(1).describe(inputs["create-scope-name"]),
    zone: zone.optional().describe(inputs["create-scope-zone"]),
    parentId: z.string().min(1).optional().describe(inputs["create-scope-parent-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const { name, zone, parentId } = input
    if (zone !== undefined && parentId !== undefined) {
      throw new CliError(texts["scope-parent-missing"])
    }
    const teamId = await session.teamId()
    const { data } = await session.client.api(ScopesApi).createScope({
      teamId,
      createScopeRequest: {
        name,
        ...(zone === undefined ? {} : { zone }),
        ...(parentId === undefined ? {} : { parentId })
      }
    })
    return data
  }
})

/** Renames a scope. */
export const updateScope = defineTool({
  name: "update_scope",
  mutating: true,
  operations: ["updateScope"],
  input: {
    scopeId: z.string().min(1).describe(inputs["update-scope-scope-id"]),
    name: z.string().min(1).describe(inputs["update-scope-name"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client.api(ScopesApi).updateScope({
      teamId,
      scopeId: input.scopeId,
      updateScopeRequest: { name: input.name }
    })
    return undefined
  }
})

/** Deletes a scope. */
export const deleteScope = defineTool({
  name: "delete_scope",
  mutating: true,
  operations: ["deleteScope"],
  input: { scopeId: z.string().min(1).describe(inputs["delete-scope-scope-id"]), ...dryRunInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client.api(ScopesApi).deleteScope({ teamId, scopeId: input.scopeId })
    return undefined
  }
})

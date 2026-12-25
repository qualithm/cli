import { DevicesApi, TeamsApi } from "@qualithm/platform"
import { z } from "zod"

import { defineTool, dryRunInput, pageInput, type Tool } from "./tool.ts"

/** Lists the teams the token's member belongs to. */
export const listTeams = defineTool({
  name: "list_teams",
  mutating: false,
  operations: ["listTeams"],
  input: { ...pageInput },
  run: async (session, input) => {
    const { data } = await session.client.api(TeamsApi).listTeams(input)
    return data
  }
})

/** Fetches a team with the caller's role and permissions in it. */
export const getTeam = defineTool({
  name: "get_team",
  mutating: false,
  operations: ["getTeam"],
  input: {
    teamId: z
      .string()
      .min(1)
      .optional()
      .describe("id of the team to fetch; empty means the team this server acts on")
  },
  run: async (session, input) => {
    const teamId = input.teamId ?? (await session.teamId())
    const { data } = await session.client.api(TeamsApi).getTeam({ teamId })
    return data
  }
})

/** Renames a team. */
export const updateTeam = defineTool({
  name: "update_team",
  mutating: true,
  operations: ["updateTeam"],
  input: {
    teamId: z.string().min(1).describe("id of the team to rename"),
    name: z.string().min(1).describe("new team name"),
    ...dryRunInput
  },
  run: async (session, input) => {
    await session.client
      .api(TeamsApi)
      .updateTeam({ teamId: input.teamId, updateTeamRequest: { name: input.name } })
    return undefined
  }
})

/** Deletes a team. */
export const deleteTeam = defineTool({
  name: "delete_team",
  mutating: true,
  operations: ["deleteTeam"],
  input: {
    teamId: z.string().min(1).describe("id of the team to delete"),
    ...dryRunInput
  },
  run: async (session, input) => {
    await session.client.api(TeamsApi).deleteTeam({ teamId: input.teamId })
    return undefined
  }
})

/** Reads the latest state of every device in a team. */
export const getTeamDeviceState = defineTool({
  name: "get_team_device_state",
  mutating: false,
  operations: ["listTeamDeviceStates"],
  input: {
    teamId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "id of the team to read device state for; empty means the team this server acts on"
      ),
    ...pageInput
  },
  run: async (session, input) => {
    const { teamId, ...page } = input
    const { data } = await session.client
      .api(DevicesApi)
      .listTeamDeviceStates({ teamId: teamId ?? (await session.teamId()), ...page })
    return data
  }
})

/** Team tools: create, inspect, update and delete teams. */
export const teamTools: readonly Tool[] = [
  listTeams,
  getTeam,
  updateTeam,
  deleteTeam,
  getTeamDeviceState
]

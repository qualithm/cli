import type { RoleAssignmentPage, Team, TeamPage, ZoneList } from "@qualithm/platform"

import { appLink, nextSteps, toRun } from "../next.ts"
import { table, when, yesNo } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import { deleteTeam, getTeam, listTeams, updateTeam } from "../tools/teams.ts"
import { listRoles, listZones } from "../tools/workspace.ts"
import {
  type Command,
  PAGE_OPTIONS,
  pageArgs,
  requireOption,
  requirePositional,
  seeOne
} from "./command.ts"

const texts = textsOf("messages-commands")

/** `qualithm team …`: the teams you belong to. */
export const teamCommands: readonly Command[] = [
  {
    path: ["team", "list"],
    aliases: ["ls"],
    tool: listTeams,
    options: PAGE_OPTIONS,
    toInput: ({ values }) => pageArgs(values),
    human: (data: unknown): string => {
      const { items } = data as TeamPage
      return (
        table([["ID", "NAME", "YOUR ROLE"], ...items.map((t) => [t.id, t.name, t.memberRole])]) +
        seeOne("team", items)
      )
    }
  },
  {
    path: ["team", "get"],
    aliases: ["show"],
    tool: getTeam,
    options: {},
    toInput: ({ positionals }) => ({ teamId: positionals[0] === "" ? undefined : positionals[0] }),
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const team = data as Team
      return (
        table([
          ["id", team.id],
          ["name", team.name],
          ["yourRole", team.memberRole],
          ["createdAt", when(team.createdAt)]
        ]) +
        nextSteps(
          [texts["open-it"], appLink(app, "teams", team.id, "settings", "general")],
          [texts["see-members"], toRun("member", "list", "--team", team.id)]
        )
      )
    }
  },
  {
    path: ["team", "update"],
    aliases: ["patch"],
    tool: updateTeam,
    options: { name: { type: "string" } },
    toInput: ({ values, positionals }) => ({
      teamId: requirePositional(positionals, 0, texts["team-id"]),
      name: requireOption(values, "name")
    }),
    human: (_data, input) =>
      `${fillText(texts["team-renamed"], { id: String(input.teamId), name: String(input.name) })}\n${nextSteps(
        [texts["see-it"], toRun("team", "get", String(input.teamId))]
      )}`
  },
  {
    path: ["team", "delete"],
    aliases: ["rm"],
    tool: deleteTeam,
    deletes: {
      look: getTeam,
      warning: (name) => fillText(texts["delete-team"], { name })
    },
    options: {},
    toInput: ({ positionals }) => ({
      teamId: requirePositional(positionals, 0, texts["team-id"])
    }),
    human: (_data, input) => `${fillText(texts["team-deleted"], { id: String(input.teamId) })}\n`
  }
]

/** `qualithm role …`: your role in each team. */
export const roleCommands: readonly Command[] = [
  {
    path: ["role", "list"],
    aliases: ["ls"],
    tool: listRoles,
    options: PAGE_OPTIONS,
    toInput: ({ values }) => pageArgs(values),
    human: (data: unknown): string =>
      table([
        ["TEAM", "NAME", "ROLE"],
        ...(data as RoleAssignmentPage).items.map((r) => [r.teamId, r.teamName, r.role])
      ])
  }
]

/** `qualithm zone …`: where a scope's devices and readings can be kept. */
export const zoneCommands: readonly Command[] = [
  {
    path: ["zone", "list"],
    aliases: ["ls"],
    tool: listZones,
    options: {},
    toInput: () => ({}),
    human: (data: unknown): string => {
      const { zones } = data as ZoneList
      const open = zones.find((zone) => zone.open)
      return (
        table([["ID", "NAME", "OPEN"], ...zones.map((z) => [z.id, z.name, yesNo(z.open)])]) +
        nextSteps([
          texts["create-scope-there"],
          open === undefined
            ? undefined
            : toRun("scope", "create", "--name", "lab", "--zone", open.id)
        ])
      )
    }
  }
]

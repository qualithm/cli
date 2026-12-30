import type {
  InviteLink,
  TeamInvite,
  TeamInvitePage,
  TeamInviteResults,
  TeamMember,
  TeamMemberPage,
  TeamMembership
} from "@qualithm/platform"

import { CliError } from "../envelope.ts"
import { appLink, nextSteps, toRun } from "../next.ts"
import { dash, table, when } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import {
  acceptInvite,
  createTeamInvite,
  getTeamMember,
  listTeamInvites,
  listTeamMembers,
  lookupInvite,
  removeTeamMember,
  resendTeamInvite,
  revokeTeamInvite,
  updateTeamMember
} from "../tools/members.ts"
import {
  type Command,
  PAGE_OPTIONS,
  pageArgs,
  type ParsedArgs,
  requireOption,
  requirePositional,
  seeOne
} from "./command.ts"

const texts = textsOf("messages-commands")

const memberInput = ({ positionals }: ParsedArgs): Record<string, unknown> => ({
  memberId: requirePositional(positionals, 0, texts["member-id"])
})

const inviteInput = ({ positionals }: ParsedArgs): Record<string, unknown> => ({
  inviteId: requirePositional(positionals, 0, texts["invite-id"])
})

/** An invite's token, from the link the email holds or on its own. */
function inviteTokenInput({ positionals }: ParsedArgs): Record<string, unknown> {
  const link = requirePositional(positionals, 0, texts["invite-link"])
  const [token = ""] = link.replace(/^.*\/invites\//, "").split(/[/?#]/)
  try {
    return { token: decodeURIComponent(token) }
  } catch {
    throw new CliError(texts["invite-link-invalid"])
  }
}

function joined(data: unknown): string {
  const membership = data as TeamMembership
  return `${fillText(texts["team-joined"], { team: membership.teamId, role: membership.role })}\n${nextSteps(
    [texts["see-the-team"], toRun("team", "get", membership.teamId)]
  )}`
}

/** `qualithm member …`: the team's members and their roles. */
export const memberCommands: readonly Command[] = [
  {
    path: ["member", "list"],
    aliases: ["ls"],
    tool: listTeamMembers,
    options: PAGE_OPTIONS,
    inTeam: true,
    toInput: ({ values }) => pageArgs(values),
    human: (data: unknown): string => {
      const { items } = data as TeamMemberPage
      return (
        table([
          ["ID", "NAME", "EMAIL", "ROLE"],
          ...items.map((m) => [m.id, dash(m.accountName), m.accountEmail, m.role])
        ]) + seeOne("member", items)
      )
    }
  },
  {
    path: ["member", "get"],
    aliases: ["show"],
    tool: getTeamMember,
    options: {},
    inTeam: true,
    toInput: memberInput,
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const member = data as TeamMember
      return (
        table([
          ["id", member.id],
          ["name", dash(member.accountName)],
          ["email", member.accountEmail],
          ["role", member.role],
          ["team", member.teamName],
          ["createdAt", when(member.createdAt)]
        ]) +
        nextSteps(
          [texts["open-it"], appLink(app, "teams", member.teamId, "members", member.id)],
          [texts["change-role"], toRun("member", "update", member.id, "--role", "<role>")]
        )
      )
    }
  },
  {
    path: ["member", "update"],
    aliases: ["patch"],
    tool: updateTeamMember,
    options: { role: { type: "string" } },
    inTeam: true,
    toInput: (args) => ({ ...memberInput(args), role: requireOption(args.values, "role") }),
    human: (_data, input) =>
      `${fillText(texts["member-updated"], { id: String(input.memberId), role: String(input.role) })}\n${nextSteps(
        [texts["see-it"], toRun("member", "get", String(input.memberId))]
      )}`
  },
  {
    path: ["member", "remove"],
    aliases: ["delete", "rm"],
    tool: removeTeamMember,
    options: {},
    inTeam: true,
    toInput: memberInput,
    human: (_data, input) =>
      `${fillText(texts["member-removed"], { id: String(input.memberId) })}\n`
  }
]

/** `qualithm invite …`: invite people to the team, and read or accept an invite of your own. */
export const inviteCommands: readonly Command[] = [
  {
    path: ["invite", "list"],
    aliases: ["ls"],
    tool: listTeamInvites,
    options: PAGE_OPTIONS,
    inTeam: true,
    toInput: ({ values }) => pageArgs(values),
    human: (data: unknown): string =>
      table([
        ["ID", "EMAIL", "ROLE", "EXPIRES"],
        ...(data as TeamInvitePage).items.map((i) => [i.id, i.email, i.role, when(i.expiresAt)])
      ])
  },
  {
    path: ["invite", "create"],
    aliases: ["new"],
    tool: createTeamInvite,
    options: { role: { type: "string" } },
    inTeam: true,
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => {
      requirePositional(positionals, 0, texts["email-address"])
      return { emails: [...positionals], role: requireOption(values, "role") }
    },
    human: (data: unknown): string =>
      table([
        ["EMAIL", "RESULT", "INVITE"],
        ...(data as TeamInviteResults).items.map((r) => [
          r.email,
          r.result.replace(/_/g, " "),
          dash(r.invite?.id)
        ])
      ]) + nextSteps([texts["see-invites"], toRun("invite", "list")])
  },
  {
    path: ["invite", "resend"],
    tool: resendTeamInvite,
    options: {},
    inTeam: true,
    toInput: inviteInput,
    human: (data: unknown): string => {
      const invite = data as TeamInvite
      return `${fillText(texts["invite-resent"], { email: invite.email, time: when(invite.expiresAt) })}\n`
    }
  },
  {
    path: ["invite", "revoke"],
    aliases: ["delete", "rm"],
    tool: revokeTeamInvite,
    options: {},
    inTeam: true,
    toInput: inviteInput,
    human: (_data, input) =>
      `${fillText(texts["invite-revoked"], { id: String(input.inviteId) })}\n`
  },
  {
    path: ["invite", "get"],
    aliases: ["show"],
    tool: lookupInvite,
    options: {},
    toInput: inviteTokenInput,
    human: (data: unknown, input: Record<string, unknown>): string => {
      const { invite, forCaller } = data as InviteLink
      return (
        table([
          ["team", invite.teamName],
          ["role", invite.role],
          ["email", invite.email],
          ["invitedBy", dash(invite.inviterName)],
          ["expiresAt", when(invite.expiresAt)]
        ]) +
        (forCaller
          ? nextSteps([texts["accept-it"], toRun("invite", "accept", String(input.token))])
          : `\n${fillText(texts["invite-not-yours"], { email: invite.email })}\n`)
      )
    }
  },
  {
    path: ["invite", "accept"],
    tool: acceptInvite,
    options: {},
    toInput: inviteTokenInput,
    human: joined
  }
]

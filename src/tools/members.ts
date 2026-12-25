import { InvitesApi, MemberRole, MembersApi } from "@qualithm/platform"
import { z } from "zod"

import { textsOf } from "../text.ts"
import { defineTool, dryRunInput, pageInput, type Tool } from "./tool.ts"

const inputs = textsOf("messages-tool-inputs")

const role = z.enum(Object.values(MemberRole) as [MemberRole, ...MemberRole[]])

const teamId = (description: string): z.ZodString => z.string().min(1).describe(description)

/** Lists the active members of a team. */
export const listTeamMembers = defineTool({
  name: "list_team_members",
  mutating: false,
  operations: ["listTeamMembers"],
  input: { teamId: teamId(inputs["list-team-members-team-id"]), ...pageInput },
  run: async (session, input) => {
    const { data } = await session.client.api(MembersApi).listTeamMembers(input)
    return data
  }
})

/** Accepts an invite by id; only the account whose email it names can. */
export const addTeamMember = defineTool({
  name: "add_team_member",
  mutating: true,
  operations: ["createTeamMember"],
  input: {
    teamId: teamId(inputs["add-team-member-team-id"]),
    inviteId: z.string().min(1).describe(inputs["add-team-member-invite-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const { data } = await session.client.api(MembersApi).createTeamMember({
      teamId: input.teamId,
      createTeamMemberRequest: { inviteId: input.inviteId }
    })
    return data
  }
})

/** Fetches one team member. */
export const getTeamMember = defineTool({
  name: "get_team_member",
  mutating: false,
  operations: ["getTeamMember"],
  input: {
    teamId: teamId(inputs["id-of-the-team"]),
    memberId: z.string().min(1).describe(inputs["get-team-member-member-id"])
  },
  run: async (session, input) => {
    const { data } = await session.client.api(MembersApi).getTeamMember(input)
    return data
  }
})

/** Changes a member's role. */
export const updateTeamMember = defineTool({
  name: "update_team_member",
  mutating: true,
  operations: ["updateTeamMember"],
  input: {
    teamId: teamId(inputs["id-of-the-team"]),
    memberId: z.string().min(1).describe(inputs["update-team-member-member-id"]),
    role: role.describe(inputs["update-team-member-role"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    await session.client.api(MembersApi).updateTeamMember({
      teamId: input.teamId,
      memberId: input.memberId,
      updateTeamMemberRequest: { role: input.role }
    })
    return undefined
  }
})

/** Removes a member from a team. */
export const removeTeamMember = defineTool({
  name: "remove_team_member",
  mutating: true,
  operations: ["deleteTeamMember"],
  input: {
    teamId: teamId(inputs["id-of-the-team"]),
    memberId: z.string().min(1).describe(inputs["remove-team-member-member-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    await session.client
      .api(MembersApi)
      .deleteTeamMember({ teamId: input.teamId, memberId: input.memberId })
    return undefined
  }
})

/** Lists pending invites to a team. */
export const listTeamInvites = defineTool({
  name: "list_team_invites",
  mutating: false,
  operations: ["listTeamInvites"],
  input: { teamId: teamId(inputs["list-team-invites-team-id"]), ...pageInput },
  run: async (session, input) => {
    const { data } = await session.client.api(InvitesApi).listTeamInvites(input)
    return data
  }
})

const inviteToken = z.string().min(1).describe(inputs["invite-token"])

/** Invites email addresses to a team with one role. */
export const createTeamInvite = defineTool({
  name: "create_team_invite",
  mutating: true,
  operations: ["createTeamInvite"],
  input: {
    teamId: teamId(inputs["create-team-invite-team-id"]),
    emails: z.array(z.string().min(1)).min(1).max(20).describe(inputs["create-team-invite-emails"]),
    role: role.describe(inputs["create-team-invite-role"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const { data } = await session.client.api(InvitesApi).createTeamInvite({
      teamId: input.teamId,
      createTeamInviteRequest: { emails: input.emails, role: input.role }
    })
    return data
  }
})

/** Mails a pending invite again with a new link. */
export const resendTeamInvite = defineTool({
  name: "resend_team_invite",
  mutating: true,
  operations: ["resendTeamInvite"],
  input: {
    teamId: teamId(inputs["id-of-the-team"]),
    inviteId: z.string().min(1).describe(inputs["resend-team-invite-invite-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const { data } = await session.client
      .api(InvitesApi)
      .resendTeamInvite({ teamId: input.teamId, inviteId: input.inviteId })
    return data
  }
})

/** Withdraws a pending invite. */
export const revokeTeamInvite = defineTool({
  name: "revoke_team_invite",
  mutating: true,
  operations: ["deleteTeamInvite"],
  input: {
    teamId: teamId(inputs["id-of-the-team"]),
    inviteId: z.string().min(1).describe(inputs["revoke-team-invite-invite-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    await session.client
      .api(InvitesApi)
      .deleteTeamInvite({ teamId: input.teamId, inviteId: input.inviteId })
    return undefined
  }
})

/** Reads the invite a link token names. */
export const lookupInvite = defineTool({
  name: "lookup_invite",
  mutating: false,
  operations: ["lookupInvite"],
  input: { token: inviteToken },
  run: async (session, input) => {
    const { data } = await session.client
      .api(InvitesApi)
      .lookupInvite({ acceptInviteRequest: { token: input.token } })
    return data
  }
})

/** Accepts the invite a link token names. */
export const acceptInvite = defineTool({
  name: "accept_invite",
  mutating: true,
  operations: ["acceptInvite"],
  input: { token: inviteToken, ...dryRunInput },
  run: async (session, input) => {
    const { data } = await session.client
      .api(InvitesApi)
      .acceptInvite({ acceptInviteRequest: { token: input.token } })
    return data
  }
})

/** Member and invite tools: who belongs to a team and who's invited. */
export const memberTools: readonly Tool[] = [
  listTeamMembers,
  addTeamMember,
  getTeamMember,
  updateTeamMember,
  removeTeamMember,
  listTeamInvites,
  createTeamInvite,
  resendTeamInvite,
  revokeTeamInvite,
  lookupInvite,
  acceptInvite
]

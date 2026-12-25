import { AuthoritiesApi } from "@qualithm/platform"
import { z } from "zod"

import { defineTool, dryRunInput, pageInput } from "./tool.ts"

/** Lists the team's device certificate authorities. */
export const listAuthorities = defineTool({
  name: "list_authorities",
  mutating: false,
  operations: ["listAuthorities"],
  input: pageInput,
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(AuthoritiesApi).listAuthorities({ teamId, ...input })
    return data
  }
})

/** Creates a certificate authority that the platform generates and holds. */
export const createAuthority = defineTool({
  name: "create_authority",
  mutating: true,
  operations: ["createAuthority"],
  input: {
    name: z.string().min(1).describe("human-readable authority name"),
    kind: z
      .enum(["platform"])
      .default("platform")
      .describe("platform, the only kind: Qualithm generates the authority and holds its key"),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(AuthoritiesApi).createAuthority({
      teamId,
      createAuthorityRequest: { name: input.name, kind: input.kind }
    })
    return data
  }
})

/** Revokes one certificate authority. */
export const revokeAuthority = defineTool({
  name: "revoke_authority",
  mutating: true,
  operations: ["deleteAuthority"],
  input: {
    authorityId: z.string().min(1).describe("id of the authority to revoke"),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client
      .api(AuthoritiesApi)
      .deleteAuthority({ teamId, authorityId: input.authorityId })
    return undefined
  }
})

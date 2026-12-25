import { ApiTokensApi } from "@qualithm/platform"
import { z } from "zod"

import { textsOf } from "../text.ts"
import { defineTool, dryRunInput, pageInput } from "./tool.ts"

const inputs = textsOf("messages-tool-inputs")

/** Lists the team's member API tokens: metadata only, never secrets. */
export const listApiTokens = defineTool({
  name: "list_api_tokens",
  mutating: false,
  operations: ["listApiTokens"],
  input: pageInput,
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(ApiTokensApi).listApiTokens({ teamId, ...input })
    return data
  }
})

/** Revokes one member API token. */
export const revokeApiToken = defineTool({
  name: "revoke_api_token",
  mutating: true,
  operations: ["deleteApiToken"],
  input: {
    tokenId: z.string().min(1).describe(inputs["revoke-api-token-token-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client.api(ApiTokensApi).deleteApiToken({ teamId, tokenId: input.tokenId })
    return undefined
  }
})

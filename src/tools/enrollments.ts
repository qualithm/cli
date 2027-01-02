import { type EnrollmentCode, EnrollmentsApi } from "@qualithm/platform"
import { z } from "zod"

import { textsOf } from "../text.ts"
import { defineTool, dryRunInput, pageInput } from "./tool.ts"

const inputs = textsOf("messages-tool-inputs")
const texts = textsOf("messages-commands")

/** A new claim code, with the setup file a board connects with. */
export type EnrollmentSetup = EnrollmentCode & {
  setup: {
    /** What to do with the file. */
    instruction: string
    /** The file's name on the board. */
    file: string
    /** The file itself. A board refuses one with no network, and only a person types a Wi-Fi password in. */
    contents: {
      provisioningUrl: string
      wifi: { ssid: string; passphrase: string }
      claimCode: string
    }
  }
}

/** A board refuses a setup file whose address has no scheme, and platform may send a bare host (qualithm/pm#8681). */
function withScheme(address: string): string {
  return address.includes("://") ? address : `https://${address}`
}

/** Lists the team's one-time claim codes. */
export const listEnrollments = defineTool({
  name: "list_enrollments",
  mutating: false,
  operations: ["listEnrollments"],
  input: pageInput,
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(EnrollmentsApi).listEnrollments({ teamId, ...input })
    return data
  }
})

/** Creates a one-time claim code a device uses to join a scope. */
export const createEnrollment = defineTool({
  name: "create_enrollment",
  mutating: true,
  operations: ["createEnrollment"],
  input: {
    scopeId: z.string().min(1).describe(inputs["create-enrollment-scope-id"]),
    label: z.string().optional().describe(inputs["create-enrollment-label"]),
    expiresInMinutes: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(inputs["create-enrollment-expires-in-minutes"]),
    ...dryRunInput
  },
  run: async (session, input): Promise<EnrollmentSetup> => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(EnrollmentsApi).createEnrollment({
      teamId,
      createEnrollmentRequest: {
        scopeId: input.scopeId,
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.expiresInMinutes === undefined
          ? {}
          : { expiresInMinutes: input.expiresInMinutes })
      }
    })
    const provisioningUrl = withScheme(data.provisioningUrl)
    return {
      ...data,
      provisioningUrl,
      setup: {
        instruction: texts["claim-code-setup"],
        file: "qualithm-setup.json",
        contents: {
          provisioningUrl,
          wifi: { ssid: "<your-ssid>", passphrase: "<your-password>" },
          claimCode: data.code
        }
      }
    }
  }
})

/** Revokes one claim code. */
export const revokeEnrollment = defineTool({
  name: "revoke_enrollment",
  mutating: true,
  operations: ["deleteEnrollment"],
  input: {
    enrollmentId: z.string().min(1).describe(inputs["revoke-enrollment-enrollment-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client
      .api(EnrollmentsApi)
      .deleteEnrollment({ teamId, enrollmentId: input.enrollmentId })
    return undefined
  }
})

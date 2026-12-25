import { CredentialsApi } from "@qualithm/platform"
import { z } from "zod"

import { textsOf } from "../text.ts"
import { defineTool, dryRunInput } from "./tool.ts"

const inputs = textsOf("messages-tool-inputs")

const deviceId = (description: string): z.ZodString => z.string().min(1).describe(description)

const expiresAt = z.iso.datetime({ offset: true }).optional().describe(inputs["expires-at"])

/** Lists one device's credentials: tokens and certificates. */
export const listCredentials = defineTool({
  name: "list_credentials",
  mutating: false,
  operations: ["listDeviceCredentials"],
  input: { deviceId: deviceId(inputs["list-credentials-device-id"]) },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(CredentialsApi)
      .listDeviceCredentials({ teamId, deviceId: input.deviceId })
    return data
  }
})

/** Creates a token credential for a device; its secret is returned once. */
export const createCredential = defineTool({
  name: "create_credential",
  mutating: true,
  operations: ["createDeviceCredential"],
  input: {
    deviceId: deviceId(inputs["create-credential-device-id"]),
    label: z.string().optional().describe(inputs["human-readable-credential-label"]),
    expiresAt,
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(CredentialsApi).createDeviceCredential({
      teamId,
      deviceId: input.deviceId,
      createDeviceCredentialRequest: {
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.expiresAt === undefined ? {} : { expiresAt: new Date(input.expiresAt) })
      }
    })
    return data
  }
})

/** Issues a client certificate (mutual TLS) for a device from its certificate signing request. */
export const issueCert = defineTool({
  name: "issue_cert",
  mutating: true,
  operations: ["createDeviceCertificate"],
  input: {
    deviceId: deviceId(inputs["issue-cert-device-id"]),
    csrPem: z.string().min(1).describe(inputs["issue-cert-csr-pem"]),
    label: z.string().optional().describe(inputs["human-readable-credential-label"]),
    expiresInDays: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(inputs["issue-cert-expires-in-days"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(CredentialsApi).createDeviceCertificate({
      teamId,
      deviceId: input.deviceId,
      createDeviceCertificateRequest: {
        csrPem: input.csrPem,
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.expiresInDays === undefined ? {} : { expiresInDays: input.expiresInDays })
      }
    })
    return data
  }
})

/** Rotates a device credential, optionally revoking the old one at once. */
export const rotateCredential = defineTool({
  name: "rotate_credential",
  mutating: true,
  operations: ["rotateDeviceCredential"],
  input: {
    deviceId: deviceId(inputs["id-of-the-device-that-owns-the-credential"]),
    credentialId: z.string().min(1).describe(inputs["rotate-credential-credential-id"]),
    expiresAt,
    revoke: z.boolean().optional().describe(inputs["rotate-credential-revoke"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(CredentialsApi).rotateDeviceCredential({
      teamId,
      deviceId: input.deviceId,
      credentialId: input.credentialId,
      ...(input.revoke === true ? { revoke: "true" } : {}),
      rotateDeviceCredentialRequest:
        input.expiresAt === undefined ? {} : { expiresAt: new Date(input.expiresAt) }
    })
    return data
  }
})

/** Revokes one device credential. */
export const revokeCredential = defineTool({
  name: "revoke_credential",
  mutating: true,
  operations: ["deleteDeviceCredential"],
  input: {
    deviceId: deviceId(inputs["id-of-the-device-that-owns-the-credential"]),
    credentialId: z.string().min(1).describe(inputs["revoke-credential-credential-id"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client.api(CredentialsApi).deleteDeviceCredential({
      teamId,
      deviceId: input.deviceId,
      credentialId: input.credentialId
    })
    return undefined
  }
})

import type { CredentialPage, CredentialSecret, IssuedCertificate } from "@qualithm/platform"
import { z } from "zod"

import { CliError } from "../envelope.ts"
import { nextSteps, toRun } from "../next.ts"
import { dash, table, when } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import {
  createCredential,
  issueCert,
  listCredentials,
  revokeCredential,
  rotateCredential
} from "../tools/credentials.ts"
import { type Command, intOption, type ParsedArgs, readFileArg, stringOption } from "./command.ts"

const texts = textsOf("messages-commands")

const RFC_3339 = z.iso.datetime({ offset: true })

function requireOption(values: ParsedArgs["values"], name: string, other?: string): string[] {
  const names = other === undefined ? [name] : [name, other]
  const found = names.map((flag) => stringOption(values, flag))
  if (found.some((value) => value === undefined)) {
    throw new CliError(
      other === undefined
        ? fillText(texts["argument-missing"], { argument: `--${name}` })
        : fillText(texts["arguments-missing"], { first: `--${name}`, second: `--${other}` })
    )
  }
  return found as string[]
}

function expiresAtOption(values: ParsedArgs["values"]): string | undefined {
  const value = stringOption(values, "expires-at")
  if (value !== undefined && !RFC_3339.safeParse(value).success) {
    throw new CliError(texts["expires-at-invalid"])
  }
  return value
}

/** `qualithm credential …`: list, create, issue, rotate and revoke device credentials. */
export const credentialCommands: readonly Command[] = [
  {
    path: ["credential", "list"],
    aliases: ["ls"],
    tool: listCredentials,
    options: { device: { type: "string" } },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const [deviceId] = requireOption(values, "device")
      return { deviceId }
    },
    human: (data: unknown): string =>
      table([
        ["ID", "KIND", "LABEL", "STATUS", "EXPIRES"],
        ...(data as CredentialPage).items.map((c) => [
          c.id,
          c.kind,
          dash(c.label),
          c.status,
          when(c.expiresAt)
        ])
      ])
  },
  {
    path: ["credential", "create"],
    aliases: ["mint"],
    tool: createCredential,
    options: {
      device: { type: "string" },
      label: { type: "string" },
      "expires-at": { type: "string" }
    },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const [deviceId] = requireOption(values, "device")
      return { deviceId, label: stringOption(values, "label"), expiresAt: expiresAtOption(values) }
    },
    human: (data: unknown): string => {
      const { credential, secret } = data as CredentialSecret
      return (
        `${fillText(texts["credential-created"], { id: credential.id, device: credential.deviceId })}\n` +
        `${fillText(texts["secret-shown-once"], { secret })}\n${nextSteps([
          texts["wait-for-device"],
          toRun("device", "wait", credential.deviceId)
        ])}`
      )
    }
  },
  {
    path: ["credential", "cert"],
    tool: issueCert,
    options: {
      device: { type: "string" },
      "csr-file": { type: "string" },
      label: { type: "string" },
      "expires-days": { type: "string" }
    },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const [deviceId, csrFile] = requireOption(values, "device", "csr-file")
      return {
        deviceId,
        csrPem: readFileArg(csrFile ?? "", "csr"),
        label: stringOption(values, "label"),
        expiresInDays: intOption(values, "expires-days")
      }
    },
    human: (data: unknown): string => {
      const issued = data as IssuedCertificate
      return (
        `${fillText(texts["certificate-issued"], { id: issued.credential.id, device: issued.credential.deviceId })}\n` +
        `${fillText(texts.fingerprint, { fingerprint: dash(issued.credential.certFingerprint) })}\n${
          issued.certificatePem
        }${issued.caCertificatePem}`
      )
    }
  },
  {
    path: ["credential", "rotate"],
    tool: rotateCredential,
    options: {
      device: { type: "string" },
      credential: { type: "string" },
      "expires-at": { type: "string" },
      revoke: { type: "boolean" }
    },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const [deviceId, credentialId] = requireOption(values, "device", "credential")
      return {
        deviceId,
        credentialId,
        expiresAt: expiresAtOption(values),
        revoke: values.revoke === true
      }
    },
    human: (data: unknown): string => {
      const { credential, secret } = data as CredentialSecret
      return (
        `${fillText(texts["credential-rotated"], { from: dash(credential.rotatedFrom), to: credential.id })}\n` +
        `${fillText(texts["secret-shown-once"], { secret })}\n${nextSteps([
          texts["see-device"],
          toRun("device", "get", credential.deviceId)
        ])}`
      )
    }
  },
  {
    path: ["credential", "revoke"],
    aliases: ["delete", "rm"],
    tool: revokeCredential,
    options: { device: { type: "string" }, credential: { type: "string" } },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const [deviceId, credentialId] = requireOption(values, "device", "credential")
      return { deviceId, credentialId }
    },
    human: (_data, input) =>
      `${fillText(texts["credential-revoked"], { id: String(input.credentialId) })}\n`
  }
]

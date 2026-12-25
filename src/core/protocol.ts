import { z } from "zod"

import type { ErrorCode } from "../envelope.ts"

/** The socket API's version. A change to a request or reply shape bumps it. */
export const API_VERSION = 3

/** The longest a `logs` request may wait for output. */
export const MAX_WAIT_MS = 30000
/** The most chunks one `logs` reply carries. */
export const MAX_LIMIT = 1000

const serialNumber = z.string().min(1).optional()
const named = z.string().min(1)

const requestSchema = z.discriminatedUnion("verb", [
  z.object({ api: z.number().int(), verb: z.literal("hello") }),
  z.object({ api: z.number().int(), verb: z.literal("shutdown") }),
  z.object({ api: z.number().int(), verb: z.literal("list") }),
  z.object({
    api: z.number().int(),
    verb: z.literal("flash"),
    serialNumber,
    /** Erase the board's Wi-Fi details and device credential too. */
    erase: z.boolean().optional()
  }),
  /** Writes an image file to an ESP32; `path` is absolute, since the core has its own folder. */
  z.object({
    api: z.number().int(),
    verb: z.literal("flash_image"),
    serialNumber,
    path: z
      .string()
      .startsWith("/")
      .or(z.string().regex(/^[A-Za-z]:[\\/]/))
  }),
  z.object({ api: z.number().int(), verb: z.literal("reset"), serialNumber }),
  z.object({ api: z.number().int(), verb: z.literal("run"), serialNumber, code: z.string() }),
  z.object({
    api: z.number().int(),
    verb: z.literal("logs"),
    serialNumber,
    after: z.number().int().min(0).optional(),
    wait_ms: z.number().int().min(0).max(MAX_WAIT_MS).optional(),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional()
  }),
  z.object({ api: z.number().int(), verb: z.literal("write"), serialNumber, data: z.string() }),
  z.object({
    api: z.number().int(),
    verb: z.literal("deploy"),
    serialNumber,
    files: z.array(z.object({ path: z.string().regex(/^\/./), data: z.string() })).min(1),
    /** The device SDK release among `files`, which the calling CLI pins. */
    sdk: z.string().min(1),
    dryRun: z.boolean().optional(),
    setup: z
      .object({
        provisioningUrl: z.string().startsWith("https://"),
        claimCode: z.string().min(1),
        wifi: z.object({ ssid: z.string().min(1), passphrase: z.string() }).optional(),
        replaceCredential: z.boolean().optional()
      })
      .optional()
  }),
  z.object({ api: z.number().int(), verb: z.literal("probe"), serialNumber }),
  z.object({ api: z.number().int(), verb: z.literal("release"), serialNumber: named }),
  z.object({ api: z.number().int(), verb: z.literal("reconnect"), serialNumber: named })
])

/** One request line a client sends the core. */
export type CoreRequest = z.infer<typeof requestSchema>

/** A request without its `api` field; the client adds it. */
export type Unversioned<T> = T extends unknown ? Omit<T, "api"> : never

/** A failure's code on the socket: the CLI's codes, plus a refused API version. */
export type CoreErrorCode = ErrorCode | "api_mismatch"

/** One reply line the core sends back. */
export type CoreResponse =
  | { api: number; ok: true; data?: unknown }
  | { api: number; ok: false; error: { code: CoreErrorCode; message: string } }

/** What `hello` answers with. */
export type Hello = {
  /** The running core's `qualithm` version. */
  version: string
  pid: number
  /** Whether it can open a board's serial port; absent from a core that predates the field. */
  serial?: boolean
}

/** A request line that isn't JSON or doesn't match any verb. */
export class BadRequestError extends Error {
  override readonly name = "BadRequestError"
}

/**
 * Reads one request line.
 *
 * @param line - the line, without its newline
 * @returns the request
 * @throws {BadRequestError} when the line isn't JSON or names no known verb
 */
export function parseRequest(line: string): CoreRequest {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    throw new BadRequestError("request is not json")
  }
  const parsed = requestSchema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where =
      issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`
    // Part of the protocol, so it stays in code: a client from another version matches these words.
    throw new BadRequestError(`bad request${where}: ${issue?.message ?? "invalid"}`)
  }
  return parsed.data
}

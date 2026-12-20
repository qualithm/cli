import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

import { CliError } from "../envelope.ts"

/** The line a client sends first, asking the core to prove it holds the user's key. */
export type AuthHello = { auth: "hello"; nonce: string }

/** The core's answer to an {@link AuthHello}. */
export type AuthProof = { auth: "proof"; proof: string }

/**
 * Where the key that proves a core is the user's own is kept: in their own folder, which other
 * users can't read. On Windows another user can create the core's pipe first, so a client checks
 * this proof before it sends anything.
 *
 * @param home - the user's home folder
 * @returns the key file's path
 */
export function coreKeyPath(home: string = homedir()): string {
  return join(home, ".qualithm", "core.key")
}

/**
 * Creates the key file when it's missing, and keeps the key it holds otherwise, so a running core
 * and its clients never disagree.
 *
 * @param path - the key file
 */
export function ensureKey(path: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" })
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
      throw error
    }
  }
}

/**
 * Reads the key.
 *
 * @param path - the key file
 * @returns the key, or undefined when no core has made one yet
 */
export function readKey(path: string): string | undefined {
  try {
    const key = readFileSync(path, "utf8").trim()
    return key === "" ? undefined : key
  } catch {
    return undefined
  }
}

/**
 * A fresh challenge for one connection.
 *
 * @returns the nonce, hex
 */
export function newNonce(): string {
  return randomBytes(16).toString("hex")
}

/**
 * The core's answer to a challenge.
 *
 * @param key - the user's key
 * @param nonce - the client's challenge
 * @returns the proof, hex
 */
export function proveCore(key: string, nonce: string): string {
  return createHmac("sha256", key).update(`qualithm-core:${nonce}`).digest("hex")
}

/**
 * Whether `proof` answers `nonce` with `key`.
 *
 * @param key - the user's key
 * @param nonce - the challenge the client sent
 * @param proof - what the core answered
 * @returns true when the core holds the key
 */
export function proofHolds(key: string, nonce: string, proof: string): boolean {
  const want = Buffer.from(proveCore(key, nonce), "hex")
  const got = Buffer.from(proof, "hex")
  return want.length === got.length && timingSafeEqual(want, got)
}

/**
 * The program on the core's pipe can't prove it's this user's core: another user's program may
 * hold the pipe's name.
 */
export class UnprovenCoreError extends CliError {
  constructor(path: string) {
    super(
      `the program on ${path} can't prove it's your qualithm core: run \`qualithm core stop\`, then try again; if it still fails, another program holds that pipe`,
      "conflict"
    )
  }
}

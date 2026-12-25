/**
 * `qualithm upgrade` and the install scripts share one path: read the version from the npm
 * registry, download that platform package's tarball, check it against the registry's sha512
 * integrity, and put its binary in place of the running one.
 */
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, rename, rm, writeFile } from "node:fs/promises"
import { gunzipSync } from "node:zlib"

import { cliText } from "../_hub/cli-text.ts"
import { CliError } from "../envelope.ts"
import { fillText } from "../text.ts"
import { binaryName, MAIN_PACKAGE, platformPackage, type Target } from "./packages.ts"

const { texts } = cliText["messages-release"]

/** The registry every channel reads. */
export const NPM_REGISTRY = "https://registry.npmjs.org"

/** A `fetch` the upgrade goes through; tests pass their own. */
export type RegistryFetch = (url: string) => Promise<Response>

/** A package version as the registry describes it. */
export type Release = {
  version: string
  /** The tarball's URL. */
  tarball: string
  /** Subresource-integrity strings, space-separated, as the registry gives them. */
  integrity: string
}

function packageUrl(registry: string, name: string, version: string): string {
  return `${registry}/${name.replaceAll("/", "%2f")}/${encodeURIComponent(version)}`
}

async function getJson(fetch: RegistryFetch, url: string): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url)
  } catch (error) {
    throw new CliError(
      fillText(texts["registry-unreachable"], { reason: String(error) }),
      "unavailable"
    )
  }
  if (response.status === 404) {
    throw new CliError(fillText(texts["release-not-found"], { url }), "not_found")
  }
  if (!response.ok) {
    throw new CliError(
      fillText(texts["registry-refused"], { status: String(response.status), url }),
      "unavailable"
    )
  }
  return response.json()
}

/**
 * The version to install: `wanted` (a version or a dist-tag), or the latest release.
 *
 * @param fetch - the registry fetch
 * @param wanted - a version or dist-tag; `latest` when absent
 * @param registry - the registry's base URL
 * @returns the version
 * @throws CliError `not_found` for an unknown version, `unavailable` when the registry fails
 */
export async function resolveVersion(
  fetch: RegistryFetch,
  wanted = "latest",
  registry = NPM_REGISTRY
): Promise<string> {
  const body = (await getJson(fetch, packageUrl(registry, MAIN_PACKAGE, wanted))) as {
    version?: unknown
  }
  if (typeof body.version !== "string") {
    throw new CliError(
      fillText(texts["version-missing"], { package: MAIN_PACKAGE, version: wanted }),
      "api"
    )
  }
  return body.version
}

/**
 * Where one platform package's tarball is, and its integrity.
 *
 * @param fetch - the registry fetch
 * @param target - the platform
 * @param version - an exact version
 * @param registry - the registry's base URL
 * @returns the release
 * @throws CliError when the registry has no such package version
 */
export async function platformRelease(
  fetch: RegistryFetch,
  target: Target,
  version: string,
  registry = NPM_REGISTRY
): Promise<Release> {
  const name = platformPackage(target)
  const body = (await getJson(fetch, packageUrl(registry, name, version))) as {
    dist?: { tarball?: unknown; integrity?: unknown }
  }
  const tarball = body.dist?.tarball
  const integrity = body.dist?.integrity
  if (typeof tarball !== "string" || typeof integrity !== "string") {
    throw new CliError(fillText(texts["tarball-missing"], { package: name, version }), "api")
  }
  return { version, tarball, integrity }
}

/**
 * Whether `bytes` match a sha512 entry of an integrity string. Other algorithms don't count, so a
 * registry that gave only a weaker hash fails.
 *
 * @param bytes - the downloaded tarball
 * @param integrity - the registry's integrity string
 * @returns whether a sha512 entry matches
 */
export function verifyIntegrity(bytes: Uint8Array, integrity: string): boolean {
  const digest = createHash("sha512").update(bytes).digest("base64")
  return integrity
    .split(/\s+/)
    .some((entry) => entry.startsWith("sha512-") && entry.slice("sha512-".length) === digest)
}

/**
 * One file out of a gzipped tarball, as npm packs them.
 *
 * @param tgz - the gzipped tarball
 * @param path - the file's path inside it, such as `package/bin/qualithm`
 * @returns the file's bytes
 * @throws CliError when the tarball doesn't hold the file
 */
export function extractFile(tgz: Uint8Array, path: string): Uint8Array {
  const tar = gunzipSync(tgz)
  const text = (from: number, length: number): string =>
    new TextDecoder().decode(tar.subarray(from, from + length)).replace(/\0.*$/s, "")
  let longName: string | undefined
  let offset = 0
  while (offset + 512 <= tar.length) {
    const name = text(offset, 100)
    if (name === "") {
      break
    }
    const size = Number.parseInt(text(offset + 124, 12).trim() || "0", 8)
    const type = text(offset + 156, 1)
    const prefix = text(offset + 345, 155)
    const body = offset + 512
    const full = longName ?? (prefix === "" ? name : `${prefix}/${name}`)
    longName = undefined
    if (type === "x") {
      // A pax header can carry the next entry's long path.
      const match = /\d+ path=([^\n]*)\n/.exec(text(body, size))
      longName = match?.[1]
    } else if ((type === "0" || type === "") && full === path) {
      return Uint8Array.from(tar.subarray(body, body + size))
    }
    offset = body + Math.ceil(size / 512) * 512
  }
  throw new CliError(fillText(texts["tarball-incomplete"], { path }), "api")
}

/** What an upgrade did, or would do. */
export type UpgradeResult = {
  from: string
  to: string
  /** The binary replaced, or that would be. */
  path: string
  /** Whether the binary changed; false when it was already at `to`. */
  changed: boolean
}

/** What an upgrade reaches for; tests pass their own. */
export type UpgradeIo = {
  fetch: RegistryFetch
  target: Target
  /** The running binary's path. */
  executable: string
  /** The running version. */
  current: string
  registry?: string
  /** Writes the new binary and swaps it in; defaults to the file system. */
  install?: (path: string, binary: Uint8Array, target: Target) => Promise<void>
}

/**
 * Replace a binary with a new one: write it beside the old, then rename it over. Windows can't
 * replace a running executable, so the old one is renamed aside first, put back if the swap
 * fails, and removed by a later upgrade once nothing runs it.
 *
 * @param path - the binary to replace
 * @param binary - the new binary
 * @param target - the platform
 */
export async function installBinary(
  path: string,
  binary: Uint8Array,
  target: Target
): Promise<void> {
  const next = `${path}.new`
  try {
    await writeFile(next, binary)
    await chmod(next, 0o755)
    if (target.platform !== "win32") {
      await rename(next, path)
      return
    }
    const old = `${path}.old`
    // A process still running the previous binary holds it open; leave it for the next upgrade.
    await rm(old, { force: true }).catch(() => undefined)
    const aside = existsSync(old) ? `${path}.${String(Date.now())}.old` : old
    await rename(path, aside)
    try {
      await rename(next, path)
    } catch (error) {
      await rename(aside, path)
      throw error
    }
  } finally {
    await rm(next, { force: true }).catch(() => undefined)
  }
}

/**
 * Move the running binary to `wanted` (a version or dist-tag; the latest release when absent).
 *
 * @param io - the registry, platform and running binary
 * @param wanted - a version or dist-tag
 * @param dryRun - resolve and report, but download and change nothing
 * @returns what changed
 * @throws CliError when the registry fails or the download doesn't verify
 */
export async function upgrade(
  io: UpgradeIo,
  wanted?: string,
  dryRun = false
): Promise<UpgradeResult> {
  const registry = io.registry ?? NPM_REGISTRY
  const to = await resolveVersion(io.fetch, wanted, registry)
  const result = { from: io.current, to, path: io.executable, changed: to !== io.current }
  if (!result.changed || dryRun) {
    return result
  }
  const release = await platformRelease(io.fetch, io.target, to, registry)
  let response: Response
  try {
    response = await io.fetch(release.tarball)
  } catch (error) {
    throw new CliError(fillText(texts["download-failed"], { reason: String(error) }), "unavailable")
  }
  if (!response.ok) {
    throw new CliError(
      fillText(texts["download-refused"], { status: String(response.status) }),
      "unavailable"
    )
  }
  const tgz = new Uint8Array(await response.arrayBuffer())
  if (!verifyIntegrity(tgz, release.integrity)) {
    throw new CliError(fillText(texts["download-corrupt"], { version: to }), "error")
  }
  const binary = extractFile(tgz, `package/bin/${binaryName(io.target)}`)
  await (io.install ?? installBinary)(io.executable, binary, io.target)
  return result
}

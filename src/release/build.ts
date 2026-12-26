/**
 * The manifests a release writes: each platform package's, and the stamp that pins
 * `@qualithm/cli` to them at the release's version.
 */
import { createHash } from "node:crypto"

import { NOTICES_FILE } from "./notices.ts"
import { binaryName, MAIN_PACKAGE, platformPackage, type Target, TARGETS } from "./packages.ts"

/** A `package.json`, as far as a release reads or writes it. */
export type PackageManifest = Record<string, unknown> & {
  name: string
  version: string
}

/**
 * A platform package's `package.json`: the binary and its notices, installable only on its platform. It
 * carries the main package's license, repository and homepage, since provenance checks the
 * repository. A Linux binary links glibc, so npm skips the package on musl and the launcher
 * runs the JavaScript build.
 *
 * @param target - the platform
 * @param version - the release's version
 * @param main - the main package's manifest
 * @returns the manifest
 */
export function platformManifest(
  target: Target,
  version: string,
  main: PackageManifest
): PackageManifest {
  return {
    name: platformPackage(target),
    version,
    description: `The Qualithm CLI binary for ${target.platform} ${target.arch}.`,
    license: main.license ?? "UNLICENSED",
    repository: main.repository,
    homepage: main.homepage,
    os: [target.platform],
    cpu: [target.arch],
    ...(target.platform === "linux" ? { libc: ["glibc"] } : {}),
    files: [`bin/${binaryName(target)}`, NOTICES_FILE],
    preferUnplugged: true
  }
}

/**
 * `@qualithm/cli`'s manifest at a release's version, depending on every platform package at
 * exactly that version, so its launcher runs the build published beside it.
 *
 * @param main - the main package's manifest as committed
 * @param version - the release's version
 * @returns the stamped manifest
 * @throws Error when `main` isn't the main package
 */
export function stampMain(main: PackageManifest, version: string): PackageManifest {
  if (main.name !== MAIN_PACKAGE) {
    throw new Error(`expected the ${MAIN_PACKAGE} manifest, got ${main.name}`)
  }
  return {
    ...main,
    version,
    optionalDependencies: Object.fromEntries(TARGETS.map((t) => [platformPackage(t), version]))
  }
}

/**
 * A `SHA256SUMS` file, as `sha256sum --check` reads it.
 *
 * @param files - each file's name and bytes
 * @returns the file's text, one line per file, sorted by name
 */
export function sha256sums(files: readonly { name: string; bytes: Uint8Array }[]): string {
  return [...files]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((f) => `${createHash("sha256").update(f.bytes).digest("hex")}  ${f.name}\n`)
    .join("")
}

/**
 * The name a binary is attached to the GitHub release under, so every platform's sits in one
 * directory.
 *
 * @param target - the platform
 * @returns the asset name
 */
export function assetName(target: Target): string {
  const suffix = target.platform === "win32" ? ".exe" : ""
  return `qualithm-${target.platform}-${target.arch}${suffix}`
}

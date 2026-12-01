/**
 * The npm packages a release publishes: one per platform holding only the compiled binary, and
 * `@qualithm/cli`, whose launcher runs the matching one.
 */

/** A platform the CLI is compiled for, named as Node's `process.platform` and `process.arch`. */
export type Target = {
  platform: "darwin" | "linux" | "win32"
  arch: "x64" | "arm64"
}

/** Every platform a release builds. */
export const TARGETS: readonly Target[] = [
  { platform: "darwin", arch: "arm64" },
  { platform: "darwin", arch: "x64" },
  { platform: "linux", arch: "arm64" },
  { platform: "linux", arch: "x64" },
  { platform: "win32", arch: "arm64" },
  { platform: "win32", arch: "x64" }
]

/** The package every channel installs from. */
export const MAIN_PACKAGE = "@qualithm/cli"

/**
 * @param target - the platform
 * @returns the npm package holding that platform's binary
 */
export function platformPackage(target: Target): string {
  return `@qualithm/cli-${target.platform}-${target.arch}`
}

/**
 * @param target - the platform
 * @returns the binary's file name on that platform
 */
export function binaryName(target: Target): string {
  return target.platform === "win32" ? "qualithm.exe" : "qualithm"
}

/**
 * @param target - the platform
 * @returns Bun's `--compile` target for it
 */
export function bunTarget(target: Target): string {
  const os = target.platform === "win32" ? "windows" : target.platform
  return `bun-${os}-${target.arch}`
}

/**
 * The target this process runs on, if a release builds one.
 *
 * @param platform - `process.platform`
 * @param arch - `process.arch`
 * @returns the target, or undefined for a platform no release covers
 */
export function currentTarget(platform: string, arch: string): Target | undefined {
  return TARGETS.find((t) => t.platform === platform && t.arch === arch)
}

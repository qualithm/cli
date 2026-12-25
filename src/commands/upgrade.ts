import { parseArgs } from "node:util"

import { cliText } from "../_hub/cli-text.ts"
import { CliError, EXIT_CODES, exitCode, failure, type Result, success } from "../envelope.ts"
import { currentTarget, MAIN_PACKAGE, type Target } from "../release/packages.ts"
import { type RegistryFetch, upgrade, type UpgradeIo } from "../release/upgrade.ts"
import { fillText, textsOf } from "../text.ts"
import { VERSION } from "../version.ts"

const texts = textsOf("messages-commands")

/** Where `qualithm upgrade` writes and what it acts on; tests pass their own. */
export type UpgradeCommandIo = {
  stdout: (text: string) => void
  stderr: (text: string) => void
  env?: Readonly<Record<string, string | undefined>>
  fetch?: RegistryFetch
  /** This machine's platform; detected when absent. */
  target?: Target
  /** The running binary, or undefined when this isn't a compiled binary. */
  executable?: string | undefined
  current?: string
  install?: UpgradeIo["install"]
}

export const UPGRADE_USAGE = fillText(cliText.help.texts.upgrade, {})

const OPTIONS = {
  version: { type: "string" },
  json: { type: "boolean" },
  "dry-run": { type: "boolean" },
  help: { type: "boolean", short: "h" }
} as const

/**
 * The running compiled binary's path, or undefined when npm owns it or the CLI runs as
 * JavaScript (from source, or npm's fallback): Bun serves a compiled binary's own modules from a
 * virtual `$bunfs` root, and npm installs its binary under `node_modules`.
 *
 * @param main - the entry module's path (`Bun.main`)
 * @param execPath - `process.execPath`
 * @returns the binary's path, or undefined
 */
export function compiledExecutable(main: string | undefined, execPath: string): string | undefined {
  const compiled = main !== undefined && /[/\\]\$bunfs[/\\]|~BUN[/\\]/.test(main)
  return compiled && !/[/\\]node_modules[/\\]/.test(execPath) ? execPath : undefined
}

function defaultExecutable(): string | undefined {
  const bun = (globalThis as { Bun?: { main?: string } }).Bun
  return compiledExecutable(bun?.main, process.execPath)
}

/**
 * Runs `qualithm upgrade`.
 *
 * @param args - the arguments after `upgrade`
 * @param io - output and the machine it acts on
 * @returns the exit code
 */
export async function runUpgrade(args: readonly string[], io: UpgradeCommandIo): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: [...args], options: OPTIONS, allowPositionals: false })
  } catch (error) {
    io.stderr(`qualithm: ${(error as Error).message}\n\n${UPGRADE_USAGE}`)
    return EXIT_CODES.usage
  }
  const flags = parsed.values
  if (flags.help === true) {
    io.stdout(UPGRADE_USAGE)
    return EXIT_CODES.ok
  }
  const json = flags.json === true
  const dryRun = flags["dry-run"] === true
  const result = await attempt(io, flags.version, dryRun)
  if (json) {
    io.stdout(`${JSON.stringify(dryRun && result.ok ? { ...result, dryRun: true } : result)}\n`)
  } else if (!result.ok) {
    io.stderr(`qualithm: ${result.message ?? texts["upgrade-failed"]}\n`)
  } else {
    const done = result.data as { from: string; to: string; path: string; changed: boolean }
    io.stdout(
      !done.changed
        ? `${fillText(texts["already-latest"], { version: done.to })}\n`
        : dryRun
          ? `${fillText(texts["would-upgrade"], { from: done.from, to: done.to, path: done.path })}\n`
          : `${fillText(texts.upgraded, { from: done.from, to: done.to, path: done.path })}\n`
    )
  }
  return exitCode(result)
}

async function attempt(
  io: UpgradeCommandIo,
  version: string | undefined,
  dryRun: boolean
): Promise<Result> {
  try {
    const executable = "executable" in io ? io.executable : defaultExecutable()
    if (executable === undefined) {
      throw new CliError(fillText(texts["upgrade-with-npm"], { package: MAIN_PACKAGE }), "error")
    }
    const target = io.target ?? currentTarget(process.platform, process.arch)
    if (target === undefined) {
      throw new CliError(
        fillText(texts["no-release-for-computer"], {
          platform: process.platform,
          arch: process.arch
        }),
        "error"
      )
    }
    const fromEnv = (io.env ?? process.env).QUALITHM_VERSION
    const wanted = version ?? (fromEnv === undefined || fromEnv === "" ? undefined : fromEnv)
    const done = await upgrade(
      {
        fetch: io.fetch ?? (async (url) => fetch(url)),
        target,
        executable,
        current: io.current ?? VERSION,
        ...(io.install === undefined ? {} : { install: io.install })
      },
      wanted,
      dryRun
    )
    return success(done)
  } catch (error) {
    return failure(error)
  }
}

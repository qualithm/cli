#!/usr/bin/env bun
/**
 * Builds a release's binaries and the npm packages that carry them.
 *
 *   bun run scripts/build-binaries.ts build --version <v> [--target <platform>-<arch>]... [--out dist/npm]
 *       compile each target (every target when none is named) into its platform package under
 *       --out, write the package's package.json and the notices of what the binary bundles, and
 *       copy the binary to <out>/assets/ under its release asset name, with the notices beside it. A darwin binary built on macOS is ad-hoc signed, as Apple silicon
 *       requires; a darwin binary cross-compiled elsewhere is refused.
 *   bun run scripts/build-binaries.ts sums [--out dist/npm]
 *       write <out>/assets/SHA256SUMS over every asset there
 *   bun run scripts/build-binaries.ts stamp --version <v>
 *       set package.json's version and pin every platform package at it
 */
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import {
  assetName,
  type PackageManifest,
  platformManifest,
  sha256sums,
  stampMain
} from "../src/release/build.ts"
import { bundledPackages, NOTICES_FILE, noticesText, readNotice } from "../src/release/notices.ts"
import {
  binaryName,
  bunTarget,
  platformPackage,
  type Target,
  TARGETS
} from "../src/release/packages.ts"

const root = join(import.meta.dir, "..")
const ENTRY = "src/bin/qualithm.ts"

function fail(message: string): never {
  process.stderr.write(`build-binaries: ${message}\n`)
  process.exit(1)
}

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { stdio: "inherit", cwd: root })
  if (result.status !== 0) {
    fail(`${command} ${args.join(" ")} exited ${String(result.status)}`)
  }
}

function mainManifest(): PackageManifest {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as PackageManifest
}

/** The notices of every package the binary bundles, and of the Bun runtime inside it. */
async function notices(): Promise<string> {
  const bundle = await Bun.build({
    entrypoints: [join(root, ENTRY)],
    target: "bun",
    metafile: true
  })
  const packages = bundledPackages(Object.keys(bundle.metafile?.inputs ?? {}))
  if (packages.length === 0) {
    fail("the bundle names no package, so its notices can't be written")
  }
  const url = `https://raw.githubusercontent.com/oven-sh/bun/bun-v${Bun.version}/LICENSE.md`
  const response = await fetch(url)
  if (!response.ok) {
    fail(`${url} answered ${String(response.status)}`)
  }
  return noticesText(
    packages.map((folder) => readNotice(resolve(root, folder))),
    {
      name: "Bun",
      version: Bun.version,
      license: "MIT, and those of the libraries it links",
      text: (await response.text()).trim()
    }
  )
}

async function build(version: string, targets: readonly Target[], out: string): Promise<void> {
  const main = mainManifest()
  const assets = join(out, "assets")
  mkdirSync(assets, { recursive: true })
  const notice = await notices()
  writeFileSync(join(assets, NOTICES_FILE), notice)
  for (const target of targets) {
    if (target.platform === "darwin" && process.platform !== "darwin") {
      fail(
        `build ${platformPackage(target)} on macOS: a cross-compiled darwin binary can't be signed`
      )
    }
    const dir = join(out, platformPackage(target).replace("@qualithm/", ""))
    const binary = join(dir, "bin", binaryName(target))
    mkdirSync(join(dir, "bin"), { recursive: true })
    run("bun", [
      "build",
      "--compile",
      `--target=${bunTarget(target)}`,
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      ENTRY,
      "--outfile",
      binary
    ])
    if (target.platform === "darwin") {
      run("codesign", ["--force", "--sign", "-", binary])
    }
    writeFileSync(
      join(dir, "package.json"),
      `${JSON.stringify(platformManifest(target, version, main), null, 2)}\n`
    )
    writeFileSync(join(dir, NOTICES_FILE), notice)
    copyFileSync(binary, join(assets, assetName(target)))
  }
}

function sums(out: string): void {
  const assets = join(out, "assets")
  const files = readdirSync(assets)
    .filter((name) => name !== "SHA256SUMS")
    .map((name) => ({ name, bytes: readFileSync(join(assets, name)) }))
  writeFileSync(join(assets, "SHA256SUMS"), sha256sums(files))
}

function stamp(version: string): void {
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify(stampMain(mainManifest(), version), null, 2)}\n`
  )
}

const { positionals, values } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    version: { type: "string" },
    target: { type: "string", multiple: true },
    out: { type: "string", default: "dist/npm" }
  }
})
const out = join(root, values.out)
const { version } = values
switch (positionals[0]) {
  case "build": {
    if (version === undefined) {
      fail("build needs --version")
    }
    const named = values.target ?? []
    const targets =
      named.length === 0
        ? TARGETS
        : named.map((n) => {
            const target = TARGETS.find((t) => `${t.platform}-${t.arch}` === n)
            return target ?? fail(`unknown target ${n}`)
          })
    await build(version, targets, out)
    break
  }
  case "sums":
    sums(out)
    break
  case "stamp":
    if (version === undefined) {
      fail("stamp needs --version")
    }
    stamp(version)
    break
  case undefined:
  default:
    fail(
      "usage: build-binaries.ts build|sums|stamp [--version <v>] [--target <platform>-<arch>]... [--out dir]"
    )
}

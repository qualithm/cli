import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { compiledExecutable, runUpgrade, type UpgradeCommandIo } from "../../../commands/upgrade.ts"
import { CliError } from "../../../envelope.ts"
import { assetName, platformManifest, sha256sums, stampMain } from "../../../release/build.ts"
import {
  binaryName,
  bunTarget,
  currentTarget,
  platformPackage,
  type Target,
  TARGETS
} from "../../../release/packages.ts"
import {
  extractFile,
  installBinary,
  platformRelease,
  resolveVersion,
  upgrade,
  verifyIntegrity
} from "../../../release/upgrade.ts"

const MAC: Target = { platform: "darwin", arch: "arm64" }
const WINDOWS: Target = { platform: "win32", arch: "x64" }

/** A ustar header block for one entry. */
function header(name: string, size: number, type: string): Uint8Array {
  const block = new Uint8Array(512)
  const put = (text: string, at: number): void => {
    block.set(new TextEncoder().encode(text), at)
  }
  put(name, 0)
  put("0000644\0", 100)
  put(`${size.toString(8).padStart(11, "0")}\0`, 124)
  put(type, 156)
  put("ustar\0", 257)
  return block
}

function pad(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(bytes.length / 512) * 512)
  out.set(bytes)
  return out
}

/** A gzipped tarball holding `files`, as `npm pack` writes one. */
function tarball(files: Record<string, string>, paxPath?: string): Uint8Array {
  const parts: Uint8Array[] = []
  for (const [name, body] of Object.entries(files)) {
    const bytes = new TextEncoder().encode(body)
    if (paxPath !== undefined) {
      const record = `${String(paxPath.length + 7 + String(paxPath.length).length)} path=${paxPath}\n`
      const pax = new TextEncoder().encode(record)
      parts.push(header("PaxHeader", pax.length, "x"), pad(pax))
    }
    parts.push(header(name, bytes.length, "0"), pad(bytes))
  }
  parts.push(new Uint8Array(1024))
  const tar = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const part of parts) {
    tar.set(part, offset)
    offset += part.length
  }
  return gzipSync(tar)
}

function sri(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`
}

/** A registry that serves `@qualithm/cli` at `latest` and one platform package at `version`. */
function registry(
  version: string,
  tgz: Uint8Array,
  integrity = sri(tgz)
): { fetch: (url: string) => Promise<Response>; calls: string[] } {
  const calls: string[] = []
  const answer = (url: string): Response => {
    calls.push(url)
    if (url.endsWith("/@qualithm%2fcli/latest") || url.endsWith(`/@qualithm%2fcli/${version}`)) {
      return Response.json({ version })
    }
    if (url.includes("/@qualithm%2fcli-darwin-arm64/")) {
      return Response.json({ dist: { tarball: "https://tarballs.test/cli.tgz", integrity } })
    }
    if (url === "https://tarballs.test/cli.tgz") {
      return new Response(tgz)
    }
    return new Response("missing", { status: 404 })
  }
  return { fetch: async (url) => Promise.resolve(answer(url)), calls }
}

describe("release packages", () => {
  it("names a package and Bun target for each of the six platforms", () => {
    expect(TARGETS.map(platformPackage)).toEqual([
      "@qualithm/cli-darwin-arm64",
      "@qualithm/cli-darwin-x64",
      "@qualithm/cli-linux-arm64",
      "@qualithm/cli-linux-x64",
      "@qualithm/cli-win32-arm64",
      "@qualithm/cli-win32-x64"
    ])
    expect(bunTarget(WINDOWS)).toBe("bun-windows-x64")
    expect(binaryName(WINDOWS)).toBe("qualithm.exe")
    expect(assetName(WINDOWS)).toBe("qualithm-win32-x64.exe")
    expect(assetName(MAC)).toBe("qualithm-darwin-arm64")
  })

  it("finds this machine's target, and none for a platform no release covers", () => {
    expect(currentTarget("linux", "x64")).toEqual({ platform: "linux", arch: "x64" })
    expect(currentTarget("freebsd", "x64")).toBeUndefined()
  })

  it("writes a platform package that installs only on its platform", () => {
    const main = {
      name: "@qualithm/cli",
      version: "0.0.0",
      license: "MIT",
      repository: { type: "git", url: "git+https://github.com/qualithm/cli.git" }
    }
    expect(platformManifest(MAC, "1.2.3", main)).toMatchObject({
      name: "@qualithm/cli-darwin-arm64",
      version: "1.2.3",
      license: "MIT",
      repository: main.repository,
      os: ["darwin"],
      cpu: ["arm64"],
      files: ["bin/qualithm", "THIRD_PARTY_NOTICES.txt"]
    })
    expect(platformManifest(MAC, "1.2.3", main).libc).toBeUndefined()
    expect(platformManifest({ platform: "linux", arch: "x64" }, "1.2.3", main).libc).toEqual([
      "glibc"
    ])
  })

  it("pins the main package to every platform package at the release's version", () => {
    const stamped = stampMain({ name: "@qualithm/cli", version: "0.0.0" }, "1.2.3")
    expect(stamped.version).toBe("1.2.3")
    expect(Object.values(stamped.optionalDependencies as Record<string, string>)).toEqual(
      Array(6).fill("1.2.3")
    )
    expect(() => stampMain({ name: "other", version: "0.0.0" }, "1.2.3")).toThrow("@qualithm/cli")
  })

  it("writes SHA256SUMS lines sha256sum --check reads, sorted by name", () => {
    const sums = sha256sums([
      { name: "b", bytes: new Uint8Array([2]) },
      { name: "a", bytes: new Uint8Array([1]) }
    ])
    const lines = sums.trimEnd().split("\n")
    expect(lines.map((l) => l.split("  ")[1])).toEqual(["a", "b"])
    expect(lines[0]).toMatch(/^[0-9a-f]{64} {2}a$/)
  })
})

describe("verifyIntegrity", () => {
  const bytes = new TextEncoder().encode("binary")

  it("accepts a matching sha512 entry among others", () => {
    expect(verifyIntegrity(bytes, `sha1-abc ${sri(bytes)}`)).toBe(true)
  })

  it("refuses a tampered download, and an integrity with no sha512", () => {
    expect(verifyIntegrity(new TextEncoder().encode("tampered"), sri(bytes))).toBe(false)
    expect(verifyIntegrity(bytes, "sha1-abc")).toBe(false)
  })
})

describe("extractFile", () => {
  it("takes one file out of an npm tarball", () => {
    const tgz = tarball({ "package/package.json": "{}", "package/bin/qualithm": "#!binary" })
    expect(new TextDecoder().decode(extractFile(tgz, "package/bin/qualithm"))).toBe("#!binary")
  })

  it("follows a pax header's long path", () => {
    const long = `package/${"d/".repeat(60)}qualithm`
    const tgz = tarball({ "package/short": "long one" }, long)
    expect(new TextDecoder().decode(extractFile(tgz, long))).toBe("long one")
  })

  it("refuses a tarball without the file", () => {
    expect(() => extractFile(tarball({ "package/x": "" }), "package/bin/qualithm")).toThrow(
      CliError
    )
  })
})

describe("registry lookups", () => {
  it("resolves latest, then the platform package's tarball and integrity", async () => {
    const { fetch } = registry("2.0.0", tarball({ "package/bin/qualithm": "x" }))
    expect(await resolveVersion(fetch)).toBe("2.0.0")
    const release = await platformRelease(fetch, MAC, "2.0.0")
    expect(release.tarball).toBe("https://tarballs.test/cli.tgz")
  })

  it("names a missing version not_found, and a failing registry unavailable", async () => {
    const { fetch } = registry("2.0.0", new Uint8Array())
    await expect(resolveVersion(fetch, "9.9.9")).rejects.toMatchObject({ code: "not_found" })
    const down = async (): Promise<Response> => Promise.resolve(new Response("", { status: 503 }))
    await expect(resolveVersion(down)).rejects.toMatchObject({ code: "unavailable" })
    const offline = async (): Promise<Response> => Promise.reject(new Error("offline"))
    await expect(resolveVersion(offline)).rejects.toMatchObject({ code: "unavailable" })
  })

  it("refuses a registry answer with no version or no tarball", async () => {
    const empty = async (): Promise<Response> => Promise.resolve(Response.json({}))
    await expect(resolveVersion(empty)).rejects.toMatchObject({ code: "api" })
    await expect(platformRelease(empty, MAC, "1.0.0")).rejects.toMatchObject({ code: "api" })
  })
})

describe("upgrade", () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "qualithm-upgrade-"))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it("verifies the download and installs its binary in place of the running one", async () => {
    const executable = join(dir, "qualithm")
    writeFileSync(executable, "old")
    const { fetch } = registry("2.0.0", tarball({ "package/bin/qualithm": "new build" }))

    const result = await upgrade({ fetch, target: MAC, executable, current: "1.0.0" })

    expect(result).toEqual({ from: "1.0.0", to: "2.0.0", path: executable, changed: true })
    expect(readFileSync(executable, "utf8")).toBe("new build")
    expect(statSync(executable).mode & 0o111).not.toBe(0)
  })

  it("refuses a tampered download and leaves the binary alone", async () => {
    const executable = join(dir, "qualithm")
    writeFileSync(executable, "old")
    const real = tarball({ "package/bin/qualithm": "new build" })
    const { fetch } = registry("2.0.0", tarball({ "package/bin/qualithm": "evil" }), sri(real))

    await expect(upgrade({ fetch, target: MAC, executable, current: "1.0.0" })).rejects.toThrow(
      "doesn't match the registry's sha512"
    )
    expect(readFileSync(executable, "utf8")).toBe("old")
  })

  it("downloads nothing when already current, or on a dry run", async () => {
    const { fetch, calls } = registry("2.0.0", new Uint8Array())
    const io = { fetch, target: MAC, executable: join(dir, "qualithm") }
    expect((await upgrade({ ...io, current: "2.0.0" })).changed).toBe(false)
    expect((await upgrade({ ...io, current: "1.0.0" }, undefined, true)).changed).toBe(true)
    expect(calls.every((url) => url.includes("@qualithm%2fcli/"))).toBe(true)
  })

  it("moves a running Windows binary aside before swapping in the new one", async () => {
    const executable = join(dir, "qualithm.exe")
    writeFileSync(executable, "old")
    writeFileSync(`${executable}.old`, "older")
    await installBinary(executable, new TextEncoder().encode("new"), WINDOWS)
    expect(readFileSync(executable, "utf8")).toBe("new")
    expect(readFileSync(`${executable}.old`, "utf8")).toBe("old")
    expect(existsSync(`${executable}.new`)).toBe(false)
  })

  it("sets a running Windows binary aside under a new name when the last one won't go", async () => {
    const executable = join(dir, "qualithm.exe")
    writeFileSync(executable, "old")
    mkdirSync(join(`${executable}.old`, "held"), { recursive: true })
    await installBinary(executable, new TextEncoder().encode("new"), WINDOWS)
    expect(readFileSync(executable, "utf8")).toBe("new")
    expect(readdirSync(dir).filter((name) => /^qualithm\.exe\.\d+\.old$/.test(name))).toHaveLength(
      1
    )
  })
})

describe("qualithm upgrade", () => {
  function io(extra: Record<string, unknown> = {}): {
    out: string[]
    err: string[]
    io: UpgradeCommandIo
  } {
    const out: string[] = []
    const err: string[] = []
    return {
      out,
      err,
      io: {
        stdout: (t: string) => out.push(t),
        stderr: (t: string) => err.push(t),
        target: MAC,
        executable: "/home/b/.qualithm/bin/qualithm",
        current: "1.0.0",
        ...extra
      }
    }
  }

  it("installs the latest release and says so", async () => {
    const installed: string[] = []
    const { fetch } = registry("2.0.0", tarball({ "package/bin/qualithm": "x" }))
    const run = io({
      fetch,
      install: async (path: string) => {
        installed.push(path)
        return Promise.resolve()
      }
    })
    expect(await runUpgrade([], run.io)).toBe(0)
    expect(installed).toEqual(["/home/b/.qualithm/bin/qualithm"])
    expect(run.out.join("")).toContain("1.0.0 → 2.0.0")
  })

  it("installs QUALITHM_VERSION, or --version over it", async () => {
    const asked: string[] = []
    const fetch = async (url: string): Promise<Response> => {
      asked.push(url)
      return Promise.resolve(Response.json({ version: url.split("/").at(-1) }))
    }
    await runUpgrade(["--dry-run"], io({ fetch, env: { QUALITHM_VERSION: "1.5.0" } }).io)
    await runUpgrade(
      ["--version", "1.6.0", "--dry-run"],
      io({ fetch, env: { QUALITHM_VERSION: "1.5.0" } }).io
    )
    expect(asked).toEqual([
      "https://registry.npmjs.org/@qualithm%2fcli/1.5.0",
      "https://registry.npmjs.org/@qualithm%2fcli/1.6.0"
    ])
  })

  it("prints a dry-run envelope with --json", async () => {
    const { fetch } = registry("2.0.0", new Uint8Array())
    const run = io({ fetch })
    expect(await runUpgrade(["--json", "--dry-run"], run.io)).toBe(0)
    expect(JSON.parse(run.out.join(""))).toMatchObject({
      ok: true,
      dryRun: true,
      data: { from: "1.0.0", to: "2.0.0", changed: true }
    })
  })

  it("says when it is already current", async () => {
    const { fetch } = registry("1.0.0", new Uint8Array())
    const run = io({ fetch })
    expect(await runUpgrade([], run.io)).toBe(0)
    expect(run.out.join("")).toBe("qualithm 1.0.0 is the latest\n")
  })

  it("points an npm install at npm instead of replacing anything", async () => {
    const run = io({ executable: undefined })
    expect(await runUpgrade([], run.io)).toBe(1)
    expect(run.err.join("")).toContain("npm install -g @qualithm/cli@latest")
  })

  it("prints its usage for --help, and refuses an unknown flag", async () => {
    const help = io()
    expect(await runUpgrade(["--help"], help.io)).toBe(0)
    expect(help.out.join("")).toContain("qualithm upgrade")
    const bad = io()
    expect(await runUpgrade(["--nope"], bad.io)).toBe(2)
  })

  it("knows a compiled binary from JavaScript by Bun's virtual root", () => {
    expect(compiledExecutable("/$bunfs/root/qualithm", "/usr/local/bin/qualithm")).toBe(
      "/usr/local/bin/qualithm"
    )
    expect(compiledExecutable("B:\\~BUN\\root\\qualithm.exe", "C:\\q.exe")).toBe("C:\\q.exe")
    expect(compiledExecutable("/home/b/cli/src/bin/qualithm.ts", "/usr/bin/bun")).toBeUndefined()
    expect(compiledExecutable(undefined, "/usr/bin/node")).toBeUndefined()
  })

  it("leaves a binary npm installed to npm", () => {
    const npm = "/usr/lib/node_modules/@qualithm/cli-linux-x64/bin/qualithm"
    expect(compiledExecutable("/$bunfs/root/qualithm", npm)).toBeUndefined()
  })
})

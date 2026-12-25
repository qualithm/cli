import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import type { CredentialStore } from "../../auth/store.ts"
import { run } from "../../cli.ts"
import { API, authCapture, fakeAuth } from "../unit/auth/fake-auth.ts"

// The real `secret-tool`, as the CLI runs it inside its own snap, against a stand-in for the
// desktop's secret portal. scripts/test-snap-store.sh installs both and starts a session bus.

let data: string
let store: CredentialStore

/** Every file under the snap's data folder, as text. */
function savedFiles(): string[] {
  return readdirSync(data, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
}

/** What another process finds, straight from `secret-tool`. */
function readElsewhere(): string {
  return execFileSync("secret-tool", ["lookup", "service", "qualithm", "account", API], {
    encoding: "utf8"
  })
}

async function startPortal(): Promise<ChildProcess> {
  const script = fileURLToPath(new URL("fake-secret-portal.py", import.meta.url))
  const portal = spawn("/usr/bin/python3", [script], { stdio: ["ignore", "pipe", "inherit"] })
  await new Promise<void>((resolve, reject) => {
    portal.stdout.once("data", () => {
      resolve()
    })
    portal.once("exit", (code) => {
      reject(new Error(`the fake portal exited with ${String(code)}`))
    })
  })
  return portal
}

beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), "qualithm-snap-"))
  vi.stubEnv("HOME", data)
  vi.stubEnv("XDG_DATA_HOME", join(data, "share"))
  vi.stubEnv("SNAP", "/snap/qualithm/1")
  vi.stubEnv("SNAP_NAME", "qualithm")
  // The CLI reads whether it's in its snap when it starts.
  vi.resetModules()
  const { keychainStore } = await import("../../auth/store.ts")
  store = keychainStore()
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(data, { recursive: true, force: true })
})

describe("the sign-in inside the CLI's own snap", () => {
  it("is refused, and never written, when the desktop has no secret portal", async () => {
    const c = authCapture(fakeAuth())
    expect(await run(["login"], { ...c.io, credentials: store })).not.toBe(0)
    expect(c.err()).toContain("the desktop's secret portal gave no key")
    expect(savedFiles()).toEqual([])
  })

  it("is saved encrypted, read by another process and removed by logout", async () => {
    const portal = await startPortal()
    try {
      const c = authCapture(fakeAuth())
      const io = { ...c.io, credentials: store }
      expect(await run(["login"], io)).toBe(0)

      const saved = JSON.parse(readElsewhere()) as { accessToken: string; refreshToken: string }
      expect(saved.refreshToken).toMatch(/^qm_oar_/)
      const files = savedFiles()
      expect(files).toHaveLength(1)
      for (const secret of [saved.accessToken, saved.refreshToken, "qm_oa"]) {
        expect(files.join("")).not.toContain(secret)
      }

      expect(await run(["logout"], io)).toBe(0)
      expect(await store.read(API)).toBeUndefined()
      expect(() => readElsewhere()).toThrow()
    } finally {
      portal.kill()
    }
  })
})

import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { DEVICE_SDK } from "../../board/sdk.ts"
import { STARTER } from "../../board/starter.ts"
import { type CliIo, run } from "../../cli.ts"
import type { CoreClient } from "../../core/client.ts"
import type { FetchAPI } from "../../platform.ts"
import { waitPacing } from "../../tools/waits.ts"
import { API, authCapture, type FakeAuth, fakeAuth } from "./auth/fake-auth.ts"
import { DEFAULT_ROUTES, ENROLLMENT, fakePlatform, type Recorded } from "./fake-platform.ts"

const T = "/v1/teams/team_1"
const page = (...items: unknown[]): { status: number; body: unknown } => ({
  status: 200,
  body: { data: { items, nextCursor: null } }
})
const CLAIMED = {
  ...ENROLLMENT,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  status: "claimed",
  claimedDeviceId: "dev_1"
}
const STATE = {
  deviceId: "dev_1",
  scopeId: "spc_1",
  online: true,
  lastSeenAt: "2026-12-01T00:01:00.000Z",
  metrics: { temperature: 21.5 },
  primary: null
}

let root: string
let auth: FakeAuth
let requests: Recorded[]
let deploys: Record<string, unknown>[]
let c: ReturnType<typeof authCapture>
const pacing = { ...waitPacing }

/** What the board, or this computer's project folder, holds. */
let held: Record<string, unknown>
/** What the platform says of the device, oldest first; the last answer stays. */
let states: unknown[]
let asked: string[]
let pending: boolean

/** A core with one blank board, or this computer as the device: it claims once it is deployed. */
const client: CoreClient = {
  send: async (request) => {
    if (request.verb === "probe") {
      return Promise.resolve({ blank: false, claimCode: false, credential: false, ...held })
    }
    if (request.verb === "deploy") {
      deploys.push(request)
      if (typeof request.serialNumber === "string") {
        held = { credential: true, device: { deviceId: "dev_1", teamId: "team_1" } }
      }
    }
    return Promise.resolve({
      board: { port: "x" },
      written: ["/main.py"],
      removed: [],
      unchanged: 0
    })
  }
}

const at = (minute: number, online = true): unknown => ({
  ...STATE,
  online,
  lastSeenAt: `2026-12-01T00:0${String(minute)}:00.000Z`
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "connect-"))
  waitPacing.intervalMs = 1
  waitPacing.sleep = async () => new Promise((resolve) => setTimeout(resolve, 1))
  auth = fakeAuth()
  deploys = []
  held = {}
  states = [STATE]
  asked = []
  pending = false
  const platform = fakePlatform({
    ...DEFAULT_ROUTES,
    // Read on each request, so a test can change them as it goes.
    get [`GET ${T}/enrollments`]() {
      return page(pending ? { ...CLAIMED, status: "pending", claimedDeviceId: null } : CLAIMED)
    },
    get [`GET ${T}/device-states`]() {
      return page(states.length > 1 ? states.shift() : states[0])
    }
  })
  ;({ requests } = platform)
  // Sign-in and the team go to the authorization server; the rest is the platform's.
  const fetch: FetchAPI = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input.toString())
    return pathname.startsWith(T) ? platform.fetch(input, init) : auth.fetch(input, init)
  }
  c = authCapture(auth, {
    fetch,
    board: {
      client,
      ask: {
        line: async () => Promise.resolve("Home"),
        secret: async (question) => {
          asked.push(question)
          return Promise.resolve("passphrase")
        }
      },
      wifiLookup: {
        networks: async () => Promise.resolve([]),
        passphrase: async () => Promise.resolve(undefined)
      },
      sdk: async () => Promise.resolve({ version: DEVICE_SDK.version, files: [] })
    }
  })
})

afterEach(async () => {
  Object.assign(waitPacing, pacing)
  await rm(root, { recursive: true, force: true })
})

const connect = async (args: string[], io: Partial<CliIo> = {}): Promise<number> =>
  run(["connect", ...args], { ...c.io, ...io })

describe("qualithm connect", () => {
  it("signs in through the browser, then takes a board to its first reading", async () => {
    const dir = join(root, "my-device")
    expect(await connect([dir, "--scope", "spc_1"])).toBe(0)
    expect(auth.opened).toHaveLength(1)
    expect(await readFile(join(dir, "main.py"), "utf8")).toBe(STARTER)
    expect(deploys).toHaveLength(1)
    expect(c.err()).toMatch(/Approve the Qualithm CLI in your browser/)
    expect(c.err()).toContain(
      `Wrote a starter project in ${dir}\n` +
        "The board has its program. Waiting for it to connect.\n" +
        "Connected. Waiting for its first reading.\n"
    )
    expect(c.out()).toBe(
      "It's online. First reading: temperature 21.5\n" +
        "Device dev_1\n\n" +
        "Open it:               https://app.example.com/scopes/spc_1/devices/dev_1\n" +
        `Change what it does:   ${dir}/main.py\n` +
        `Then send the change:  qualithm deploy ${dir}\n`
    )
    expect(c.out() + c.err()).not.toMatch(/qm_oaa_|qm_oar_|QM-1234|passphrase/)
  })

  it("doesn't open the browser when there is a sign-in or a token already", async () => {
    expect(await run(["login"], c.io)).toBe(0)
    expect(await connect([join(root, "a")])).toBe(0)
    expect(auth.opened).toHaveLength(1)

    const env = { QUALITHM_API_URL: API, QUALITHM_API_TOKEN: "qm_tok_env" }
    c.store.entries.clear()
    expect(await connect([join(root, "b")], { env })).toBe(0)
    expect(auth.opened).toHaveLength(1)
  })

  it("connects this computer with no board, and carries on in the same folder", async () => {
    const dir = join(root, "here")
    await writeFile(join(root, "keep"), "")
    expect(await connect([dir, "--virtual"])).toBe(0)
    expect(c.err()).toContain("The program is running. Waiting for it to connect.\n")
    expect(c.out()).toContain(`qualithm deploy ${dir} --virtual\n`)
    // Heard from again, not just as it was before.
    states = [at(1), at(1, false), at(1), at(2)]
    expect(await connect([dir, "--virtual"])).toBe(0)
    expect(states).toHaveLength(1)
    expect(c.err()).toContain(`Using the project in ${dir}\n`)
  })

  it("prints one envelope line with --json, and the sign-in link apart from it", async () => {
    const dir = join(root, "agent")
    expect(await connect([dir, "--json"])).toBe(0)
    const result = JSON.parse(c.out()) as { data: Record<string, unknown> }
    expect(result).toMatchObject({
      ok: true,
      data: { project: { dir, created: true }, state: { deviceId: "dev_1" } }
    })
    expect(c.err()).toContain("https://id.example.com/authorize")
  })

  it("stops before anything is written when the person says no, or the folder is in use", async () => {
    auth.consent = "deny"
    const dir = join(root, "no")
    expect(await connect([dir])).not.toBe(0)
    expect(await readdir(root)).toEqual([])
    expect(deploys).toEqual([])

    await writeFile(join(root, "photo.jpg"), "")
    expect(await connect([root])).toBe(2)
    expect(c.err()).toContain("has files but no main.py")
    expect(auth.opened).toHaveLength(1)
  })

  it("says when the scope is another team's, before writing or deploying anything", async () => {
    expect(await connect([join(root, "other"), "--scope", "spc_other"])).toBe(4)
    expect(c.err()).toContain("the team you're signed in to has no scope spc_other")
    expect(await readdir(root)).toEqual([])
    expect(deploys).toEqual([])
  })

  it("passes on any other failure to read the scope", async () => {
    const failing = fakePlatform({ [`GET ${T}/scopes/spc_1`]: { status: 403, body: {} } })
    const { fetch } = c.io
    expect(
      await connect([join(root, "x"), "--scope", "spc_1"], {
        fetch: async (input, init) =>
          String(input instanceof Request ? input.url : input).includes("/scopes/")
            ? failing.fetch(input, init)
            : fetch!(input, init)
      })
    ).not.toBe(0)
    expect(c.err()).not.toContain("has no scope")
  })

  it("plans without signing in, writing or deploying", async () => {
    const dir = join(root, "plan")
    expect(await connect([dir, "--dry-run"])).toBe(0)
    expect(c.out()).toBe(
      "Would sign you in with your browser\n" +
        `Would write a starter project in ${dir}\n` +
        "Would put it on the board plugged in here, and wait for its first reading\n"
    )
    expect(await connect([dir, "--dry-run", "--virtual"])).toBe(0)
    expect(c.out()).toContain("Would run it on this computer")
    expect(auth.opened).toEqual([])
    expect(requests).toEqual([])
    expect(await readdir(root)).toEqual([])
  })

  it("explains itself, and refuses flags it doesn't know", async () => {
    expect(await connect(["--help"])).toBe(0)
    expect(c.out()).toContain("Signs you in with your browser if you aren't yet")
    expect(await connect(["--code", "x"])).toBe(2)
  })

  it("signs in again when the stored sign-in has ended", async () => {
    expect(await run(["login"], c.io)).toBe(0)
    auth.revokeAll()
    auth.expireAccess()
    expect(await connect([join(root, "again")])).toBe(0)
    expect(auth.opened).toHaveLength(2)
    expect(c.err()).toContain("Your sign-in has ended. Signing you in again.")
  })

  it("passes on any other failure to check the sign-in", async () => {
    expect(await run(["login"], c.io)).toBe(0)
    const { fetch } = c.io
    const code = await connect([join(root, "down")], {
      fetch: async (input, init) =>
        String(input instanceof Request ? input.url : input).includes("/teams")
          ? new Response("{}", { status: 503 })
          : fetch!(input, init)
    })
    expect(code).not.toBe(0)
    expect(auth.opened).toHaveLength(1)
    expect(deploys).toEqual([])
  })

  it("asks for the passphrase again when the board never connected with the one it has", async () => {
    held = { claimCode: true, wifiNetwork: "Attic" }
    expect(await connect([join(root, "wifi")])).toBe(0)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain("Attic")
    expect(deploys[0]).toMatchObject({
      setup: { wifi: { ssid: "Attic", passphrase: "passphrase" } }
    })
  })

  it("leaves a board alone that is another team's, or holds an unknown credential", async () => {
    held = { credential: true, device: { deviceId: "dev_9", teamId: "team_9" } }
    expect(await connect([join(root, "theirs")])).toBe(5)
    expect(c.err()).toContain("belongs to another team")

    held = { credential: true }
    expect(await connect([join(root, "odd")])).toBe(5)
    expect(c.err()).toContain("the board holds a credential that names no device")
    expect(await connect([join(root, "odd"), "--virtual"])).toBe(5)
    expect(c.err()).toContain(`the device made from ${join(root, "odd")} holds a credential`)
    expect(deploys).toEqual([])
  })

  it("waits to hear from a board that was set up before, and won't pretend to change its Wi-Fi", async () => {
    held = { credential: true, device: { deviceId: "dev_1", teamId: "team_1" } }
    expect(await connect([join(root, "old"), "--wifi", "Attic"])).toBe(5)
    expect(c.err()).toContain("already set up as device dev_1")
    expect(deploys).toEqual([])

    states = [at(1), at(1), at(2)]
    expect(await connect([join(root, "old")])).toBe(0)
    expect(states).toHaveLength(1)
    expect(deploys[0]).not.toHaveProperty("setup")

    states = [at(2)]
    expect(await connect([join(root, "old"), "--timeout", "1"])).toBe(9)
    expect(c.err()).toContain("device dev_1 has its program but didn't connect")
    expect(c.err().match(/^Connected\./gm)).toHaveLength(1)
  })

  it("names the Wi-Fi network when a new board doesn't connect in time", async () => {
    pending = true
    expect(await connect([join(root, "far"), "--timeout", "1"])).toBe(9)
    expect(c.err()).toContain("check that Home is a 2.4 GHz network")
  })

  it("refuses flags that can't work before it opens the browser", async () => {
    expect(await connect(["--virtual", "--wifi", "Home"])).toBe(2)
    expect(await connect(["--virtual", "--serial", "x", "--dry-run"])).toBe(2)
    expect(await connect(["--timeout", "0"])).toBe(2)
    expect(await connect(["--json", "--code", "x"])).toBe(2)
    expect(JSON.parse(c.out())).toMatchObject({ ok: false, code: "usage" })
    expect(auth.opened).toEqual([])
  })

  it("quotes a folder with a space in the command it suggests", async () => {
    expect(await connect([join(root, "my device")])).toBe(0)
    expect(c.out()).toContain(`qualithm deploy '${join(root, "my device")}'\n`)
  })
})

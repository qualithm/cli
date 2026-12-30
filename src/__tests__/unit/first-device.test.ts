import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { DEVICE_SDK } from "../../board/sdk.ts"
import { STARTER, startProject } from "../../board/starter.ts"
import type { CoreClient } from "../../core/client.ts"
import { Session } from "../../platform.ts"
import {
  connectFirstDevice,
  type FirstDeviceRequest,
  type FirstDeviceStep
} from "../../tools/first-device.ts"
import { waitPacing } from "../../tools/waits.ts"
import {
  DEFAULT_ROUTES,
  ENROLLMENT,
  fakePlatform,
  type Recorded,
  type Reply,
  type Route
} from "./fake-platform.ts"

const T = "/v1/teams/team_1"
const list = (...items: unknown[]): Reply => ({
  status: 200,
  body: { data: { items, nextCursor: null } }
})
const PENDING = { ...ENROLLMENT, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }
const CLAIMED = { ...PENDING, status: "claimed", claimedDeviceId: "dev_1" }
const state = (lastSeenAt: string, metrics: Record<string, number>, online = true): unknown => ({
  deviceId: "dev_1",
  scopeId: "spc_1",
  online,
  lastSeenAt,
  metrics,
  primary: null
})
const EARLY = "2026-12-01T00:00:00.000Z"
const LATER = "2026-12-01T00:01:00.000Z"

let root: string
const pacing = { ...waitPacing }

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "first-device-"))
  waitPacing.intervalMs = 1
  waitPacing.sleep = async () => new Promise((resolve) => setTimeout(resolve, 1))
})

afterEach(async () => {
  Object.assign(waitPacing, pacing)
  await rm(root, { recursive: true, force: true })
})

/** A core that holds one board, and records the deploys it is sent. */
function board(
  probe: Record<string, unknown>,
  after: Record<string, unknown> = probe
): CoreClient & { deploys: Record<string, unknown>[] } {
  const deploys: Record<string, unknown>[] = []
  return {
    deploys,
    send: async (request) => {
      if (request.verb === "deploy") {
        deploys.push(request)
      }
      return Promise.resolve(
        request.verb === "probe"
          ? {
              blank: false,
              claimCode: false,
              credential: false,
              ...(deploys.length === 0 ? probe : after)
            }
          : { board: { port: "x" }, written: ["/main.py"], removed: [], unchanged: 0 }
      )
    }
  }
}

async function connect(
  client: CoreClient,
  routes: Readonly<Record<string, Route>>,
  request: Partial<FirstDeviceRequest> = {}
): Promise<{
  result: Awaited<ReturnType<typeof connectFirstDevice>>
  steps: FirstDeviceStep[]
  requests: Recorded[]
}> {
  const { fetch, requests } = fakePlatform({ ...DEFAULT_ROUTES, ...routes })
  const steps: FirstDeviceStep[] = []
  const result = await connectFirstDevice(
    new Session({ token: "qm_tok_x", fetch }),
    client,
    { dir: join(root, "my-device"), timeoutSeconds: 1, ...request },
    {
      wifi: async () => Promise.resolve({ ssid: "Home", passphrase: "pw" }),
      sdk: async () => Promise.resolve({ version: DEVICE_SDK.version, files: [] })
    },
    (step) => steps.push(step)
  )
  return { result, steps, requests }
}

describe("startProject", () => {
  it("writes the starter in a new or empty folder", async () => {
    const dir = join(root, "new")
    expect(await startProject(dir)).toEqual({ dir, created: true })
    expect(await readFile(join(dir, "main.py"), "utf8")).toBe(STARTER)
  })

  it("never changes a program that is there", async () => {
    await writeFile(join(root, "main.py"), "print(1)")
    expect(await startProject(root)).toEqual({ dir: root, created: false })
    expect(await readFile(join(root, "main.py"), "utf8")).toBe("print(1)")
  })

  it("refuses a folder of other files, and leaves it as it was", async () => {
    await writeFile(join(root, "photo.jpg"), "")
    await expect(startProject(root)).rejects.toThrow("has files but no main.py")
    expect(await readdir(root)).toEqual(["photo.jpg"])
  })
})

describe("connectFirstDevice", () => {
  it("takes a new board to its first reading", async () => {
    const client = board({})
    const { result, steps, requests } = await connect(client, {
      [`GET ${T}/enrollments`]: [list(PENDING), list(CLAIMED)],
      [`GET ${T}/device-states`]: [
        list(),
        list(state(EARLY, {})),
        list(state(EARLY, { temperature: 21.5 }))
      ]
    })
    expect(steps).toEqual(["project", "deployed", "connected", "reading"])
    expect(result.project.created).toBe(true)
    expect(result.state.metrics).toEqual({ temperature: 21.5 })
    expect(client.deploys).toHaveLength(1)
    expect(client.deploys[0]?.setup).toMatchObject({ claimCode: "QM-1234" })
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1)
    expect(JSON.stringify(result)).not.toMatch(/QM-1234|"pw"/)
  })

  it("uses this computer as the device, with no Wi-Fi", async () => {
    // The device it left running used an earlier code, so the new one is never used.
    const client = board(
      { claimCode: true },
      { credential: true, device: { deviceId: "dev_1", teamId: "team_1" } }
    )
    await connect(
      client,
      {
        [`GET ${T}/enrollments`]: list(PENDING),
        [`GET ${T}/device-states`]: list(state(EARLY, { load: 1 }))
      },
      { virtual: true }
    )
    expect(client.deploys[0]?.serialNumber).toMatch(/^virtual:/)
    expect(client.deploys[0]?.setup).not.toHaveProperty("wifi")
  })

  it("waits for a board that was claimed before to be heard from again", async () => {
    const client = board({ credential: true, device: { deviceId: "dev_1", teamId: "team_1" } })
    const { result, requests } = await connect(client, {
      [`GET ${T}/device-states`]: [
        list(state(EARLY, { temperature: 1 })),
        list(state(EARLY, { temperature: 1 })),
        list(state(LATER, { temperature: 2 }))
      ]
    })
    expect(result.state.metrics).toEqual({ temperature: 2 })
    expect(requests.filter((r) => r.method === "POST")).toEqual([])
  })

  it("says what to do when the board never connects, or never sends", async () => {
    const waiting = connect(
      board({}),
      { [`GET ${T}/enrollments`]: list(PENDING) },
      { timeoutSeconds: 0.02 }
    )
    await expect(waiting).rejects.toMatchObject({ code: "timeout" })
    const quiet = connect(
      board({}),
      {
        [`GET ${T}/enrollments`]: list(CLAIMED),
        [`GET ${T}/device-states`]: list(state(EARLY, {}))
      },
      { timeoutSeconds: 0.02 }
    )
    await expect(quiet).rejects.toThrow("device dev_1 connected but sent no reading")
  })

  it("says so when the claim code ran out or was revoked", async () => {
    const expired = connect(board({}), {
      [`GET ${T}/enrollments`]: list({ ...PENDING, expiresAt: EARLY })
    })
    await expect(expired).rejects.toThrow("claim code expired: create a new claim code")
    const revoked = connect(board({}), {
      [`GET ${T}/enrollments`]: list({ ...PENDING, status: "revoked" })
    })
    await expect(revoked).rejects.toThrow("claim code revoked")
  })

  it("refuses a board whose credential names no device, before deploying to it", async () => {
    const client = board({ credential: true })
    await expect(connect(client, {})).rejects.toThrow(
      "the board holds a credential that names no device"
    )
    expect(client.deploys).toEqual([])
  })
})

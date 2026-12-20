import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  coreKeyPath,
  ensureKey,
  newNonce,
  proofHolds,
  proveCore,
  readKey,
  UnprovenCoreError
} from "../../../core/auth.ts"
import { clientKeyPath, sendCore, StaleCoreError } from "../../../core/client.ts"
import { Core } from "../../../core/core.ts"
import { API_VERSION } from "../../../core/protocol.ts"
import { type CoreServer, serveCore } from "../../../core/server.ts"
import { fakeOps } from "./fake-ops.ts"

const dirs: string[] = []
const closers: (() => Promise<void> | void)[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-"))
  dirs.push(dir)
  return dir
}

function paths(): { socket: string; key: string } {
  const dir = tempDir()
  return { socket: join(dir, ".qualithm", "core.sock"), key: join(dir, ".qualithm", "core.key") }
}

async function serve(socket: string, key: string): Promise<CoreServer> {
  const running: { server?: CoreServer } = {}
  const onShutdown = (): void => {
    void running.server?.close()
  }
  const server = await serveCore(new Core(fakeOps(), "9.9.9", onShutdown), socket, {
    platform: process.platform,
    sweep_interval_ms: 10,
    key_path: key
  })
  running.server = server
  closers.push(async () => server.close())
  return server
}

/** A program on the core's path that answers each line with `answer` and records what it got. */
async function squatter(
  path: string,
  answer: (line: string) => string | undefined
): Promise<string[]> {
  mkdirSync(join(path, ".."), { recursive: true })
  const got: string[] = []
  const server = createServer((socket: Socket) => {
    let buffer = ""
    socket.setEncoding("utf8")
    socket.on("data", (chunk: string) => {
      buffer += chunk
      for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        got.push(line)
        const reply = answer(line)
        if (reply !== undefined) {
          socket.write(`${reply}\n`)
        }
      }
    })
    socket.on("error", () => undefined)
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  closers.push(() => {
    server.close()
  })
  return got
}

/** A program on the core's path that answers its first line with `reply`. */
async function squatterOnce(path: string, reply: string): Promise<() => Promise<void>> {
  mkdirSync(join(path, ".."), { recursive: true })
  const server = createServer((socket: Socket) => {
    socket.once("data", () => {
      socket.write(`${reply}\n`)
    })
    socket.on("error", () => undefined)
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  return async () =>
    new Promise<void>((resolve) => {
      server.close(() => {
        resolve()
      })
    })
}

afterEach(async () => {
  for (const close of closers.splice(0)) {
    await close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("core key", () => {
  it("lives in the user's own folder", () => {
    expect(coreKeyPath("/home/me")).toBe(join("/home/me", ".qualithm", "core.key"))
  })

  it("is checked only on Windows", () => {
    expect(clientKeyPath("darwin")).toBeUndefined()
    expect(clientKeyPath("linux")).toBeUndefined()
    expect(clientKeyPath("win32")).toMatch(/core\.key$/)
  })

  it("is made once, readable only by the user, and kept across starts", () => {
    const { key } = paths()
    expect(readKey(key)).toBeUndefined()
    ensureKey(key)
    const first = readKey(key)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(statSync(key).mode & 0o777).toBe(0o600)
    ensureKey(key)
    expect(readKey(key)).toBe(first)
  })

  it("reads an empty key file as no key", () => {
    const { key } = paths()
    mkdirSync(join(key, ".."), { recursive: true })
    writeFileSync(key, "\n")
    expect(readKey(key)).toBeUndefined()
  })

  it("fails on a key folder it can't write", () => {
    const { key } = paths()
    mkdirSync(join(key, ".."), { recursive: true, mode: 0o500 })
    try {
      expect(() => {
        ensureKey(key)
      }).toThrow(/EACCES/)
    } finally {
      chmodSync(join(key, ".."), 0o700)
    }
  })

  it("holds only for the key and challenge it was made with", () => {
    const nonce = newNonce()
    expect(nonce).toMatch(/^[0-9a-f]{32}$/)
    const proof = proveCore("k1", nonce)
    expect(proofHolds("k1", nonce, proof)).toBe(true)
    expect(proofHolds("k2", nonce, proof)).toBe(false)
    expect(proofHolds("k1", newNonce(), proof)).toBe(false)
    expect(proofHolds("k1", nonce, "abcd")).toBe(false)
  })
})

describe.skipIf(process.platform === "win32")("a core that proves its key", () => {
  it("answers a client that checks the proof", async () => {
    const { socket, key } = paths()
    await serve(socket, key)
    expect(readFileSync(key, "utf8")).toMatch(/^[0-9a-f]{64}$/)
    expect(await sendCore(socket, { verb: "hello" }, key)).toMatchObject({ version: "9.9.9" })
  })

  it("still answers a client that doesn't ask for the proof", async () => {
    const { socket, key } = paths()
    await serve(socket, key)
    expect(await sendCore(socket, { verb: "hello" }, undefined)).toMatchObject({ version: "9.9.9" })
  })

  it("treats a malformed challenge as a bad request", async () => {
    const { socket, key } = paths()
    await serve(socket, key)
    for (const line of ['{"auth"', '{"auth":"hello"}', '{"auth":"hello","nonce":1}', "null"]) {
      const reply = await rawExchange(socket, line)
      expect(reply).toMatchObject({ ok: false, error: { code: "usage" } })
    }
  })

  it("is stopped by a shutdown that checks the proof", async () => {
    const { socket, key } = paths()
    const server = await serve(socket, key)
    await sendCore(socket, { verb: "shutdown" }, key)
    await server.closed
  })
})

describe.skipIf(process.platform === "win32")("a program squatting on the core's pipe", () => {
  it("gets nothing but the challenge when it can't prove the key", async () => {
    const { socket, key } = paths()
    ensureKey(key)
    const got = await squatter(socket, () =>
      JSON.stringify({ auth: "proof", proof: proveCore("not the key", "x") })
    )
    const refused = sendCore(socket, { verb: "list" }, key)
    await expect(refused).rejects.toBeInstanceOf(UnprovenCoreError)
    await expect(refused).rejects.toMatchObject({ code: "conflict" })
    expect(got).toHaveLength(1)
    expect(JSON.parse(got[0] ?? "")).toMatchObject({ auth: "hello" })
  })

  it("can't pass off a success as the core's reply", async () => {
    const { socket, key } = paths()
    ensureKey(key)
    const got = await squatter(socket, () => JSON.stringify({ api: API_VERSION, ok: true }))
    await expect(sendCore(socket, { verb: "list" }, key)).rejects.toBeInstanceOf(UnprovenCoreError)
    expect(got).toHaveLength(1)
  })

  it("can't answer the challenge with something that isn't a proof", async () => {
    const { socket, key } = paths()
    ensureKey(key)
    await squatter(socket, () => "1")
    await expect(sendCore(socket, { verb: "list" }, key)).rejects.toBeInstanceOf(UnprovenCoreError)
  })

  it("is given up on when it never answers the challenge", async () => {
    const { socket, key } = paths()
    ensureKey(key)
    const got = await squatter(socket, () => undefined)
    await expect(sendCore(socket, { verb: "list" }, key, 50)).rejects.toBeInstanceOf(
      UnprovenCoreError
    )
    expect(got).toHaveLength(1)
  })

  it("can't crash the client with a reply that isn't a response", async () => {
    const { socket, key } = paths()
    ensureKey(key)
    for (const reply of [
      "null",
      '{"ok":false,"error":null}',
      '{"ok":false,"error":{"code":"api_mismatch","message":"x"}}'
    ]) {
      const close = await squatterOnce(socket, reply)
      await expect(sendCore(socket, { verb: "list" }, key)).rejects.toBeInstanceOf(
        UnprovenCoreError
      )
      await close()
    }
  })

  it("gets only the challenge when there's no key yet", async () => {
    const { socket, key } = paths()
    const got = await squatter(socket, () => JSON.stringify({ api: API_VERSION, ok: true }))
    await expect(sendCore(socket, { verb: "list" }, key)).rejects.toThrow(
      /can't prove it's your qualithm core/
    )
    expect(got).toHaveLength(1)
    expect(JSON.parse(got[0] ?? "")).toMatchObject({ auth: "hello" })
  })

  it("is let go on shutdown when it never answers the challenge", async () => {
    const { socket, key } = paths()
    const got = await squatter(socket, (line) =>
      line.includes('"shutdown"') ? JSON.stringify({ api: API_VERSION, ok: true }) : undefined
    )
    await sendCore(socket, { verb: "shutdown" }, key, 50)
    expect(got.filter((line) => line.includes('"shutdown"'))).toHaveLength(1)
  })
})

describe.skipIf(process.platform === "win32")("a core from before the proof", () => {
  const refusal = JSON.stringify({
    api: API_VERSION,
    ok: false,
    error: { code: "usage", message: "bad request at verb: Invalid discriminator value" }
  })

  it("is reported as stale, with or without a key", async () => {
    const { socket, key } = paths()
    await squatter(socket, () => refusal)
    await expect(sendCore(socket, { verb: "list" }, key)).rejects.toBeInstanceOf(StaleCoreError)
    ensureKey(key)
    await expect(sendCore(socket, { verb: "list" }, key)).rejects.toBeInstanceOf(StaleCoreError)
  })

  it("still stops on shutdown, with or without a key", async () => {
    const { socket, key } = paths()
    const got = await squatter(socket, (line) =>
      line.includes('"shutdown"') ? JSON.stringify({ api: API_VERSION, ok: true }) : refusal
    )
    await sendCore(socket, { verb: "shutdown" }, key)
    ensureKey(key)
    await sendCore(socket, { verb: "shutdown" }, key)
    expect(got.filter((line) => line.includes('"shutdown"'))).toHaveLength(2)
  })
})

async function rawExchange(path: string, line: string): Promise<unknown> {
  const { connect } = await import("node:net")
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let buffer = ""
    socket.setEncoding("utf8")
    socket.on("connect", () => {
      socket.write(`${line}\n`)
    })
    socket.on("data", (chunk: string) => {
      buffer += chunk
      const end = buffer.indexOf("\n")
      if (end !== -1) {
        socket.destroy()
        resolve(JSON.parse(buffer.slice(0, end)))
      }
    })
    socket.on("error", reject)
  })
}

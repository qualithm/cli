import { describe, expect, it } from "vitest"

import { keychainStore, secretEnv, type SecretHost, type StoredLogin } from "../../../auth/store.ts"

const ORIGIN = "https://api.example.com"
const LOGIN: StoredLogin = {
  accessToken: "qm_oaa_a",
  refreshToken: "qm_oar_r",
  expiresAt: 1_800_000_000_000,
  scope: "manager"
}

type Call = { command: string; args: readonly string[]; input?: string; timeoutMs?: number }

function host(
  platform: NodeJS.Platform,
  reply: (call: Call) => string | { code: number | string }
): SecretHost & { calls: Call[] } {
  const calls: Call[] = []
  return {
    platform,
    calls,
    run: async (command, args, input, timeoutMs) => {
      const call = {
        command,
        args,
        ...(input === undefined ? {} : { input }),
        ...(timeoutMs === undefined ? {} : { timeoutMs })
      }
      calls.push(call)
      const result = reply(call)
      if (typeof result === "string") {
        return Promise.resolve(result)
      }
      return Promise.reject(Object.assign(new Error("failed"), result))
    }
  }
}

const decodedScript = (args: readonly string[]): string =>
  Buffer.from(args.at(-1) ?? "", "base64").toString("utf16le")

describe("keychainStore on macOS", () => {
  it("writes over stdin, so the secret never shows on a command line", async () => {
    const h = host("darwin", () => "")
    await keychainStore(h).write(ORIGIN, LOGIN)
    const [call] = h.calls
    expect(call?.command).toBe("security")
    expect(call?.args).toEqual(["-i"])
    expect(call?.args.join(" ")).not.toContain("qm_oar_")
    const hex = /-X ([0-9a-f]+)\n$/.exec(call?.input ?? "")?.[1] ?? ""
    expect(JSON.parse(Buffer.from(hex, "hex").toString("utf8"))).toEqual(LOGIN)
    expect(call?.input).toContain(`-s qualithm -a "${ORIGIN}"`)
  })

  it("reads the entry back, and treats a missing one as none", async () => {
    const found = host("darwin", () => `${JSON.stringify(LOGIN)}\n`)
    expect(await keychainStore(found).read(ORIGIN)).toEqual(LOGIN)
    expect(found.calls[0]?.args).toEqual([
      "find-generic-password",
      "-s",
      "qualithm",
      "-a",
      ORIGIN,
      "-w"
    ])
    expect(await keychainStore(host("darwin", () => ({ code: 44 }))).read(ORIGIN)).toBeUndefined()
    expect(await keychainStore(host("darwin", () => "not json")).read(ORIGIN)).toBeUndefined()
    expect(await keychainStore(host("darwin", () => '{"a":1}')).read(ORIGIN)).toBeUndefined()
  })

  it("keeps a sandboxed app's sign-in in an entry of its own", async () => {
    const mac = host("darwin", () => JSON.stringify(LOGIN))
    const store = keychainStore({ ...mac, container: "com.qualithm.desktop" })
    await store.read(ORIGIN)
    await store.write(ORIGIN, LOGIN)
    await store.clear(ORIGIN)
    const [read, write, clear] = mac.calls
    expect(read?.args.slice(1, 3)).toEqual(["-s", "qualithm:com.qualithm.desktop"])
    expect(write?.input).toContain(`-s qualithm:com.qualithm.desktop -a "${ORIGIN}"`)
    expect(clear?.args.slice(1, 3)).toEqual(["-s", "qualithm:com.qualithm.desktop"])
  })

  it("keeps a container's name from adding to the command", async () => {
    const mac = host("darwin", () => "")
    await keychainStore({ ...mac, container: 'a" -T /x\ny' }).write(ORIGIN, LOGIN)
    expect(mac.calls[0]?.input).toMatch(/^add-generic-password -U -s qualithm:a---T--x-y -a "/)
  })

  it("reports a keychain that refuses", async () => {
    const refusing = keychainStore(host("darwin", () => ({ code: 51 })))
    await expect(refusing.read(ORIGIN)).rejects.toThrow(
      "could not read the sign-in from this computer's keychain: failed"
    )
    await expect(refusing.write(ORIGIN, LOGIN)).rejects.toThrow(
      "could not save the sign-in to this computer's keychain"
    )
    await expect(refusing.clear(ORIGIN)).rejects.toThrow(
      "could not clear the sign-in from this computer's keychain"
    )
  })

  it("clears the entry, and a missing one is fine", async () => {
    const h = host("darwin", () => ({ code: 44 }))
    await keychainStore(h).clear(ORIGIN)
    expect(h.calls[0]?.args[0]).toBe("delete-generic-password")
  })

  it("refuses an origin that could break out of the command", async () => {
    await expect(
      keychainStore(host("darwin", () => "")).write('https://x" -A', LOGIN)
    ).rejects.toThrow("not an API origin")
  })
})

describe("keychainStore on Linux", () => {
  it("stores through secret-tool with the secret on stdin", async () => {
    const h = host("linux", () => "")
    await keychainStore(h).write(ORIGIN, LOGIN)
    expect(h.calls[0]).toEqual({
      command: "secret-tool",
      args: ["store", "--label=Qualithm CLI sign-in", "service", "qualithm", "account", ORIGIN],
      input: JSON.stringify(LOGIN)
    })
  })

  it("looks the entry up, treating not found and no secret-tool as none", async () => {
    expect(await keychainStore(host("linux", () => JSON.stringify(LOGIN))).read(ORIGIN)).toEqual(
      LOGIN
    )
    expect(await keychainStore(host("linux", () => ({ code: 1 }))).read(ORIGIN)).toBeUndefined()
    expect(
      await keychainStore(host("linux", () => ({ code: "ENOENT" }))).read(ORIGIN)
    ).toBeUndefined()
    await expect(keychainStore(host("linux", () => ({ code: 2 }))).read(ORIGIN)).rejects.toThrow(
      "could not read the sign-in"
    )
  })

  it("says how to get a keychain when secret-tool is missing", async () => {
    const missing = keychainStore(host("linux", () => ({ code: "ENOENT" })))
    await expect(missing.write(ORIGIN, LOGIN)).rejects.toThrow(
      "this computer has no keychain the CLI can use: install secret-tool (libsecret), or set QUALITHM_API_TOKEN"
    )
    await missing.clear(ORIGIN)
    await expect(
      keychainStore(host("linux", () => ({ code: 3 }))).write(ORIGIN, LOGIN)
    ).rejects.toThrow("could not save")
    await expect(keychainStore(host("linux", () => ({ code: 3 }))).clear(ORIGIN)).rejects.toThrow(
      "could not clear"
    )
  })
})

describe("keychainStore in the CLI's own snap", () => {
  it("says what the desktop needs when the sign-in can't be encrypted", async () => {
    const snap = keychainStore({ ...host("linux", () => ({ code: 1 })), ownSnap: true })
    await expect(snap.write(ORIGIN, LOGIN)).rejects.toThrow(
      "the desktop's secret portal gave no key to encrypt the sign-in with: install xdg-desktop-portal and gnome-keyring, then log in to the desktop again, or set QUALITHM_API_TOKEN"
    )
  })

  it("passes on the snap's name only when the snap is its own", () => {
    const own = { HOME: "/home/ada", SNAP_NAME: "qualithm" }
    expect(secretEnv(own)).toEqual(own)
    expect(secretEnv({ HOME: "/home/ada", SNAP_NAME: "code" })).toEqual({ HOME: "/home/ada" })
  })
})

describe("keychainStore on Windows", () => {
  it("writes to Credential Manager with the secret on stdin", async () => {
    const h = host("win32", () => "")
    await keychainStore(h).write(ORIGIN, LOGIN)
    const [call] = h.calls
    expect(call?.command).toBe("powershell.exe")
    expect(call?.input).toBe(JSON.stringify(LOGIN))
    const script = decodedScript(call?.args ?? [])
    expect(script).toContain(
      `[QualithmCredential]::Write('qualithm:${ORIGIN}', [Console]::In.ReadToEnd())`
    )
    expect(script).toContain("CredWriteW")
    expect(script).not.toContain("qm_oar_")
  })

  it("reads and deletes the entry", async () => {
    const h = host("win32", (call) =>
      decodedScript(call.args).includes("::Read(") ? JSON.stringify(LOGIN) : ""
    )
    const store = keychainStore(h)
    expect(await store.read(ORIGIN)).toEqual(LOGIN)
    await store.clear(ORIGIN)
    expect(decodedScript(h.calls[1]?.args ?? [])).toContain(
      `[QualithmCredential]::Delete('qualithm:${ORIGIN}')`
    )
    expect(await keychainStore(host("win32", () => "")).read(ORIGIN)).toBeUndefined()
  })

  it("reports a failure", async () => {
    const failing = keychainStore(host("win32", () => ({ code: 1 })))
    await expect(failing.read(ORIGIN)).rejects.toThrow("could not read")
    await expect(failing.write(ORIGIN, LOGIN)).rejects.toThrow("could not save")
    await expect(failing.clear(ORIGIN)).rejects.toThrow("could not clear")
  })

  it("names the cause and QUALITHM_API_TOKEN, in one line, with no logon session", async () => {
    const h = host("win32", () => ({ code: 13 }))
    const message =
      "this Windows session has no keychain, because it isn't a desktop sign-in: set QUALITHM_API_TOKEN"
    await expect(keychainStore(h).read(ORIGIN)).rejects.toThrow(message)
    await expect(keychainStore(h).write(ORIGIN, LOGIN)).rejects.toThrow(message)
    // ERROR_NO_SUCH_LOGON_SESSION leaves the helper with that exit code.
    expect(decodedScript(h.calls[0]?.args ?? [])).toContain("if (e == 1312) Environment.Exit(13);")
  })

  it("gives up on a keychain that doesn't answer", async () => {
    const h = host("win32", () => ({ code: "ETIMEDOUT" }))
    await expect(keychainStore(h).read(ORIGIN)).rejects.toThrow(
      "this computer's keychain didn't answer: run the command from a desktop sign-in, or set QUALITHM_API_TOKEN"
    )
    expect(h.calls[0]?.timeoutMs).toBe(180_000)
  })
})

describe("keychainStore elsewhere", () => {
  it("holds nothing and refuses to save", async () => {
    const store = keychainStore(host("freebsd", () => ""))
    expect(await store.read(ORIGIN)).toBeUndefined()
    await store.clear(ORIGIN)
    await expect(store.write(ORIGIN, LOGIN)).rejects.toThrow(
      "this computer has no keychain the CLI can use: set QUALITHM_API_TOKEN"
    )
  })
})

describe("defaultSecretHost", () => {
  it("passes stdin to the command and rejects with its exit code", async () => {
    const { defaultSecretHost } = await import("../../../auth/store.ts")
    expect(await defaultSecretHost.run("cat", [], "hello")).toBe("hello")
    await expect(defaultSecretHost.run("false", [])).rejects.toMatchObject({ code: 1 })
  })

  it("reports the command's own first line, never its command line", async () => {
    const { defaultSecretHost } = await import("../../../auth/store.ts")
    await expect(
      defaultSecretHost.run("sh", ["-c", "echo access denied >&2; echo more >&2; exit 3"])
    ).rejects.toMatchObject({ code: 3, message: "access denied" })
    await expect(defaultSecretHost.run("sh", ["-c", "exit 4"])).rejects.toMatchObject({
      message: "sh exited with 4"
    })
  })

  it("stops waiting at the timeout, even while a grandchild holds the output open", async () => {
    const { defaultSecretHost } = await import("../../../auth/store.ts")
    const started = Date.now()
    await expect(
      defaultSecretHost.run("sh", ["-c", "sleep 5 & wait"], undefined, 200)
    ).rejects.toMatchObject({ code: "ETIMEDOUT" })
    expect(Date.now() - started).toBeLessThan(3000)
  })
})

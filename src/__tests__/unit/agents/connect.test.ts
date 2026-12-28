import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  type AgentHost,
  type AgentsResult,
  connectAgents,
  defaultAgentHost,
  disconnectAgents,
  type ExecResult,
  execRunner,
  qualithmServer,
  stableExecutable
} from "../../../agents/connect.ts"

const QUALITHM = "/opt/qualithm/bin/qualithm"

type Fake = {
  host: AgentHost
  root: string
  calls: string[][]
  file: (...parts: string[]) => string
}

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qualithm-agents-"))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
}

/** The ChatGPT app as it installs, with the bundle identifier that tells its two apps apart. */
function putChatgpt(apps: string, identifier: string): void {
  put(
    join(apps, "ChatGPT.app", "Contents", "Info.plist"),
    `<plist><dict><key>CFBundleIdentifier</key><string>${identifier}</string></dict></plist>`
  )
}

/**
 * A machine under a temporary home, with fake `claude` and `codex` executables on its PATH that
 * edit the configs the real CLIs would.
 */
function fake(
  options: {
    platform?: NodeJS.Platform
    desktop?: boolean
    claude?: boolean
    codex?: boolean
    chatgpt?: boolean
    vscode?: boolean
    cursor?: boolean
    antigravity?: boolean
    agy?: boolean
    kiro?: boolean
    kimi?: boolean
    copilot?: boolean
    zed?: boolean
    fail?: string
    server?: { command: string; args: string[] }
  } = {}
): Fake {
  const home = join(root, "home")
  const bin = join(root, "bin")
  const apps = join(root, "Applications")
  mkdirSync(home, { recursive: true })
  mkdirSync(bin, { recursive: true })
  const platform = options.platform ?? "darwin"
  if (options.desktop === true) {
    mkdirSync(join(home, "Library", "Application Support", "Claude"), { recursive: true })
  }
  if (options.claude === true) {
    put(join(bin, "claude"), "")
  }
  if (options.codex === true) {
    put(join(bin, "codex"), "")
  }
  if (options.chatgpt === true) {
    putChatgpt(apps, "com.openai.codex")
  }
  if (options.vscode === true) {
    mkdirSync(join(home, "Library", "Application Support", "Code", "User"), { recursive: true })
  }
  if (options.cursor === true) {
    mkdirSync(join(home, ".cursor"), { recursive: true })
  }
  if (options.antigravity === true) {
    mkdirSync(join(home, ".gemini", "antigravity"), { recursive: true })
  }
  if (options.agy === true) {
    put(join(bin, "agy"), "")
  }
  if (options.kiro === true) {
    mkdirSync(join(home, ".kiro"), { recursive: true })
  }
  if (options.kimi === true) {
    mkdirSync(join(home, ".kimi-code"), { recursive: true })
  }
  if (options.copilot === true) {
    mkdirSync(join(home, ".copilot"), { recursive: true })
  }
  if (options.zed === true) {
    mkdirSync(join(home, ".config", "zed"), { recursive: true })
  }
  const calls: string[][] = []
  const claudeJson = join(home, ".claude.json")
  const codexToml = join(home, ".codex", "config.toml")
  const exec: AgentHost["exec"] = async (file, args) => Promise.resolve(step(file, args))
  function step(file: string, args: readonly string[]): ExecResult {
    const name = file.split("/").at(-1) ?? file
    calls.push([name, ...args])
    if (options.fail === name) {
      return { code: 1, stdout: "", stderr: `${name}: something broke\nmore detail` }
    }
    const [, verb] = args
    if (name === "claude") {
      const doc = existsSync(claudeJson) ? readJson(claudeJson) : {}
      const servers = (doc.mcpServers ?? {}) as Record<string, unknown>
      if (verb === "add") {
        const at = args.indexOf("--")
        servers[args[at - 1] ?? ""] = {
          type: "stdio",
          command: args[at + 1],
          args: args.slice(at + 2),
          env: {}
        }
        put(claudeJson, JSON.stringify({ ...doc, mcpServers: servers }))
      } else {
        const kept = Object.entries(servers).filter(([key]) => key !== args.at(-1))
        put(claudeJson, JSON.stringify({ ...doc, mcpServers: Object.fromEntries(kept) }))
      }
    } else {
      const text = existsSync(codexToml) ? readFileSync(codexToml, "utf8") : ""
      if (verb === "add") {
        const at = args.indexOf("--")
        const list = args
          .slice(at + 2)
          .map((a) => JSON.stringify(a))
          .join(", ")
        put(
          codexToml,
          `${text}[mcp_servers.${args[2] ?? ""}]\ncommand = ${JSON.stringify(args[at + 1])}\nargs = [${list}]\n`
        )
      } else {
        put(codexToml, text.replace(/\[mcp_servers\.qualithm\][^[]*/, ""))
      }
    }
    return { code: 0, stdout: "", stderr: "" }
  }
  return {
    root,
    calls,
    file: (...parts) => join(home, ...parts),
    host: {
      platform,
      home,
      env: { PATH: `${join(root, "nowhere")}:${bin}` },
      applications: [apps],
      server: options.server ?? { command: QUALITHM, args: ["mcp"] },
      exec
    }
  }
}

const DESKTOP = ["Library", "Application Support", "Claude", "claude_desktop_config.json"]
const VSCODE = ["Library", "Application Support", "Code", "User", "mcp.json"]
const CURSOR = [".cursor", "mcp.json"]
const ANTIGRAVITY = [".gemini", "config", "mcp_config.json"]
const GEMINI = [".gemini", "settings.json"]
const KIRO = [".kiro", "settings", "mcp.json"]
const KIMI = [".kimi-code", "mcp.json"]
const COPILOT = [".copilot", "mcp-config.json"]
const ZED = [".config", "zed", "settings.json"]
const ALL = {
  desktop: true,
  claude: true,
  codex: true,
  chatgpt: true,
  vscode: true,
  cursor: true,
  antigravity: true,
  agy: true,
  kiro: true,
  kimi: true,
  copilot: true,
  zed: true
}

function statuses(result: AgentsResult): Record<string, string> {
  return Object.fromEntries(result.agents.map((a) => [a.agent, a.status]))
}

describe("qualithmServer", () => {
  it("runs a compiled binary with mcp alone", () => {
    expect(qualithmServer("/usr/local/bin/qualithm", "/$bunfs/root/qualithm")).toEqual({
      command: "/usr/local/bin/qualithm",
      args: ["mcp"]
    })
  })

  it("names the runtime and the script for a script install", () => {
    expect(qualithmServer("/usr/bin/node", "/usr/lib/qualithm.js")).toEqual({
      command: "/usr/bin/node",
      args: ["/usr/lib/qualithm.js", "mcp"]
    })
    expect(qualithmServer("C:\\node\\node.exe", undefined).args).toEqual(["mcp"])
  })

  it("describes this machine by default", () => {
    const host = defaultAgentHost()
    expect(host.platform).toBe(process.platform)
    expect(host.server.args.at(-1)).toBe("mcp")
  })
})

describe("stableExecutable", () => {
  function cellar(): { node: string; bin: string; other: string } {
    const node = join(root, "Cellar", "node", "26.13.1_2", "bin", "node")
    put(node, "")
    const bin = join(root, "bin")
    const other = join(root, "other")
    mkdirSync(bin, { recursive: true })
    mkdirSync(other, { recursive: true })
    symlinkSync(node, join(bin, "node"))
    return { node, bin, other }
  }

  it("names the link on PATH instead of the versioned Cellar binary", () => {
    const { node, bin, other } = cellar()
    writeFileSync(join(other, "node"), "")
    const path = ["", "relative", other, bin].join(":")
    const found = stableExecutable(node, path, "darwin")
    expect(found).toBe(join(bin, "node"))
    expect(found).not.toContain("Cellar")
  })

  it("keeps the running path when nothing on PATH links to it", () => {
    const { node, other } = cellar()
    expect(stableExecutable(node, other, "darwin")).toBe(node)
    expect(stableExecutable(node, undefined, "darwin")).toBe(node)
  })

  it("splits a Windows PATH on semicolons", () => {
    const real = (p: string): string => {
      if (p === "C:\\nodejs\\node.exe" || p === "C:\\link\\node.exe") {
        return "C:\\nodejs\\node.exe"
      }
      throw new Error("missing")
    }
    const stable = stableExecutable("C:\\nodejs\\node.exe", "C:\\link;C:\\nodejs", "win32", real)
    expect(stable).toBe("C:\\link\\node.exe")
  })

  it("rewrites an entry that pins the Cellar path", async () => {
    const f = fake({
      desktop: true,
      server: { command: "/opt/homebrew/bin/node", args: [QUALITHM, "mcp"] }
    })
    const old = {
      command: "/opt/homebrew/Cellar/node/26.13.1_2/bin/node",
      args: [QUALITHM, "mcp"]
    }
    put(f.file(...DESKTOP), JSON.stringify({ mcpServers: { qualithm: old } }))
    const result = await connectAgents(f.host, { dryRun: false })
    expect(result.agents[0]).toMatchObject({ status: "connected", before: old })
    expect(readFileSync(f.file(...DESKTOP), "utf8")).not.toContain("Cellar")
  })
})

describe("detection", () => {
  it("reports every agent as not installed on a bare machine", async () => {
    const { host } = fake()
    expect(statuses(await connectAgents(host, { dryRun: false }))).toEqual({
      "claude-desktop": "not_installed",
      "claude-code": "not_installed",
      "chatgpt-desktop": "not_installed",
      "codex-cli": "not_installed",
      vscode: "not_installed",
      cursor: "not_installed",
      antigravity: "not_installed",
      "antigravity-cli": "not_installed",
      kiro: "not_installed",
      "kimi-code": "not_installed",
      "copilot-cli": "not_installed",
      zed: "not_installed"
    })
  })

  it("finds Claude desktop by its app bundle when it has no config dir yet", async () => {
    const f = fake()
    mkdirSync(join(f.root, "Applications", "Claude.app"), { recursive: true })
    const result = await connectAgents(f.host, { dryRun: false })
    expect(statuses(result)["claude-desktop"]).toBe("connected")
    expect(readJson(f.file(...DESKTOP))).toEqual({
      mcpServers: { qualithm: { command: QUALITHM, args: ["mcp"] } }
    })
  })

  it("leaves out OpenAI's earlier ChatGPT app, which doesn't read config.toml", async () => {
    const f = fake()
    putChatgpt(join(f.root, "Applications"), "com.openai.chat")
    const result = await connectAgents(f.host, { dryRun: false })
    expect(statuses(result)["chatgpt-desktop"]).toBe("not_installed")
    expect(existsSync(f.file(".codex"))).toBe(false)
  })

  it("looks for app bundles on macOS only", async () => {
    const f = fake({ platform: "linux", chatgpt: true })
    mkdirSync(join(f.root, "Applications", "Claude.app"), { recursive: true })
    expect(statuses(await connectAgents(f.host, { dryRun: false }))).toMatchObject({
      "claude-desktop": "not_installed",
      "chatgpt-desktop": "not_installed"
    })
  })

  it("finds Claude desktop's config under XDG_CONFIG_HOME on Linux and APPDATA on Windows", async () => {
    const linux = fake({ platform: "linux" })
    const xdg = join(root, "xdg")
    mkdirSync(join(xdg, "Claude"), { recursive: true })
    const onLinux = await connectAgents(
      { ...linux.host, env: { ...linux.host.env, XDG_CONFIG_HOME: xdg } },
      { dryRun: true }
    )
    expect(onLinux.agents[0]?.config).toBe(join(xdg, "Claude", "claude_desktop_config.json"))

    mkdirSync(linux.file(".config", "Claude"), { recursive: true })
    const plain = await connectAgents(linux.host, { dryRun: true })
    expect(plain.agents[0]?.config).toBe(
      linux.file(".config", "Claude", "claude_desktop_config.json")
    )

    const appData = join(root, "AppData")
    mkdirSync(join(appData, "Claude"), { recursive: true })
    const onWindows = await connectAgents(
      { ...linux.host, platform: "win32", env: { APPDATA: appData } },
      { dryRun: true }
    )
    expect(onWindows.agents[0]?.config).toBe(join(appData, "Claude", "claude_desktop_config.json"))
    mkdirSync(linux.file("AppData", "Roaming", "Claude"), { recursive: true })
    const noAppData = await connectAgents(
      { ...linux.host, platform: "win32", env: {} },
      { dryRun: true }
    )
    expect(noAppData.agents[0]?.status).toBe("would_connect")
  })

  it("finds a Windows agent CLI by its PATHEXT extension", async () => {
    const f = fake()
    put(join(root, "win", "claude.cmd"), "")
    const result = await connectAgents(
      { ...f.host, platform: "win32", env: { PATH: `;${join(root, "win")}` } },
      { dryRun: true }
    )
    expect(statuses(result)["claude-code"]).toBe("would_connect")
    const noPath = await connectAgents({ ...f.host, platform: "win32", env: {} }, { dryRun: true })
    expect(statuses(noPath)["claude-code"]).toBe("not_installed")
  })

  it("finds VS Code and Grok Build by their app bundles but not by a launcher on PATH", async () => {
    const f = fake()
    mkdirSync(join(f.root, "Applications", "Visual Studio Code.app"), { recursive: true })
    put(join(f.root, "bin", "code"), "")
    put(join(f.root, "bin", "cursor"), "")
    expect(statuses(await connectAgents(f.host, { dryRun: false }))).toMatchObject({
      vscode: "connected",
      cursor: "not_installed"
    })
    // Grok Build is Cursor renamed; a copy that hasn't updated keeps the old bundle name.
    for (const bundle of ["Grok Build.app", "Cursor.app"]) {
      rmSync(f.file(".cursor"), { recursive: true, force: true })
      const app = join(f.root, "Applications", bundle)
      mkdirSync(app, { recursive: true })
      expect(statuses(await connectAgents(f.host, { dryRun: false })).cursor).toBe("connected")
      rmSync(app, { recursive: true })
    }
    expect(readJson(f.file(...CURSOR))).toEqual({
      mcpServers: { qualithm: { command: QUALITHM, args: ["mcp"] } }
    })
  })

  it("finds VS Code's user mcp.json under XDG_CONFIG_HOME on Linux and APPDATA on Windows", async () => {
    const linux = fake({ platform: "linux" })
    const xdg = join(root, "xdg")
    mkdirSync(join(xdg, "Code", "User"), { recursive: true })
    const onLinux = await connectAgents(
      { ...linux.host, env: { ...linux.host.env, XDG_CONFIG_HOME: xdg } },
      { dryRun: true }
    )
    expect(onLinux.agents[4]?.config).toBe(join(xdg, "Code", "User", "mcp.json"))

    const appData = join(root, "AppData")
    mkdirSync(join(appData, "Code", "User"), { recursive: true })
    const onWindows = await connectAgents(
      { ...linux.host, platform: "win32", env: { APPDATA: appData } },
      { dryRun: true }
    )
    expect(onWindows.agents[4]).toMatchObject({
      status: "would_connect",
      config: join(appData, "Code", "User", "mcp.json")
    })
  })

  it("reads Claude Code from CLAUDE_CONFIG_DIR and Codex from CODEX_HOME when set", async () => {
    const f = fake({ claude: true, codex: true })
    const env = { ...f.host.env, CLAUDE_CONFIG_DIR: join(root, "cc"), CODEX_HOME: join(root, "cx") }
    const result = await connectAgents({ ...f.host, env }, { dryRun: true })
    expect(result.agents[1]?.config).toBe(join(root, "cc", ".claude.json"))
    expect(result.agents[3]?.config).toBe(join(root, "cx", "config.toml"))
  })

  it("finds Antigravity by its folder or app bundle and writes its global MCP file", async () => {
    const f = fake({ antigravity: true })
    put(
      f.file(...ANTIGRAVITY),
      JSON.stringify({ mcpServers: { other: { command: "x", args: [] } } })
    )
    const result = await connectAgents(f.host, { dryRun: false })
    expect(statuses(result)).toMatchObject({
      antigravity: "connected",
      "antigravity-cli": "not_installed"
    })
    expect(readJson(f.file(...ANTIGRAVITY))).toEqual({
      mcpServers: {
        other: { command: "x", args: [] },
        qualithm: { command: QUALITHM, args: ["mcp"] }
      }
    })

    const bundled = fake()
    rmSync(bundled.file(".gemini"), { recursive: true, force: true })
    mkdirSync(join(bundled.root, "Applications", "Antigravity.app"), { recursive: true })
    expect(statuses(await connectAgents(bundled.host, { dryRun: false })).antigravity).toBe(
      "connected"
    )
  })

  it("connects the Antigravity CLI alone, by its launcher or its folder", async () => {
    const f = fake({ agy: true })
    const result = await connectAgents(f.host, { dryRun: false })
    expect(statuses(result)).toMatchObject({
      antigravity: "not_installed",
      "antigravity-cli": "connected"
    })
    expect(readJson(f.file(...ANTIGRAVITY))).toEqual({
      mcpServers: { qualithm: { command: QUALITHM, args: ["mcp"] } }
    })
    expect(statuses(await connectAgents(f.host, { dryRun: false }))["antigravity-cli"]).toBe(
      "already_connected"
    )

    const ran = fake()
    rmSync(join(ran.root, "bin", "agy"), { force: true })
    mkdirSync(ran.file(".gemini", "antigravity-cli"), { recursive: true })
    expect(statuses(await disconnectAgents(ran.host, { dryRun: false }))["antigravity-cli"]).toBe(
      "removed"
    )
  })

  it("writes the file Antigravity and its CLI share once, and reports both", async () => {
    const f = fake({ antigravity: true, agy: true })
    for (const [run, status] of [
      [connectAgents, "connected"],
      [connectAgents, "already_connected"],
      [disconnectAgents, "removed"],
      [disconnectAgents, "not_connected"]
    ] as const) {
      const result = await run(f.host, { dryRun: false })
      expect(statuses(result)).toMatchObject({ antigravity: status, "antigravity-cli": status })
      expect(result.agents.find((a) => a.agent === "antigravity-cli")?.via).toBe("antigravity")
    }
  })

  it("connects Kiro, the Kimi Code CLI and the Copilot CLI, each in its own file", async () => {
    const f = fake({ kiro: true, kimi: true, copilot: true })
    expect(statuses(await connectAgents(f.host, { dryRun: false }))).toMatchObject({
      kiro: "connected",
      "kimi-code": "connected",
      "copilot-cli": "connected"
    })
    const entry = { command: QUALITHM, args: ["mcp"] }
    expect(readJson(f.file(...KIRO))).toEqual({ mcpServers: { qualithm: entry } })
    expect(readJson(f.file(...KIMI))).toEqual({ mcpServers: { qualithm: entry } })
    expect(readJson(f.file(...COPILOT))).toEqual({
      mcpServers: { qualithm: { type: "local", tools: ["*"], ...entry } }
    })
    const again = await connectAgents(f.host, { dryRun: false })
    expect(statuses(again)).toMatchObject({
      kiro: "already_connected",
      "kimi-code": "already_connected",
      "copilot-cli": "already_connected"
    })
  })

  it("finds Kiro by its app bundle, and ignores other tools' kimi and copilot launchers", async () => {
    const f = fake()
    mkdirSync(join(f.root, "Applications", "Kiro.app"), { recursive: true })
    put(join(f.root, "bin", "kimi"), "")
    put(join(f.root, "bin", "copilot"), "")
    expect(statuses(await connectAgents(f.host, { dryRun: false }))).toMatchObject({
      kiro: "connected",
      "kimi-code": "not_installed",
      "copilot-cli": "not_installed"
    })
    expect(existsSync(f.file(...COPILOT))).toBe(false)
  })

  it("rewrites a Copilot CLI entry missing type or tools, keeping the user's own settings", async () => {
    const f = fake({ copilot: true, kiro: true })
    put(
      f.file(...COPILOT),
      JSON.stringify({ mcpServers: { qualithm: { command: QUALITHM, args: ["mcp"] } } })
    )
    put(
      f.file(...KIRO),
      JSON.stringify({
        mcpServers: {
          qualithm: { command: "/old/qualithm", args: ["mcp"], autoApprove: ["list_devices"] }
        }
      })
    )
    expect(statuses(await connectAgents(f.host, { dryRun: false }))).toMatchObject({
      kiro: "connected",
      "copilot-cli": "connected"
    })
    expect(readJson(f.file(...COPILOT))).toEqual({
      mcpServers: { qualithm: { type: "local", tools: ["*"], command: QUALITHM, args: ["mcp"] } }
    })
    expect(readJson(f.file(...KIRO))).toEqual({
      mcpServers: { qualithm: { autoApprove: ["list_devices"], command: QUALITHM, args: ["mcp"] } }
    })
    expect(statuses(await connectAgents(f.host, { dryRun: false }))).toMatchObject({
      kiro: "already_connected",
      "copilot-cli": "already_connected"
    })
  })

  it("follows KIMI_CODE_HOME and COPILOT_HOME, and ignores them when empty", async () => {
    const f = fake()
    const kimiHome = join(f.root, "kimi")
    const copilotHome = join(f.root, "copilot")
    mkdirSync(kimiHome, { recursive: true })
    mkdirSync(copilotHome, { recursive: true })
    const host = {
      ...f.host,
      env: { ...f.host.env, KIMI_CODE_HOME: kimiHome, COPILOT_HOME: copilotHome }
    }
    expect(statuses(await connectAgents(host, { dryRun: false }))).toMatchObject({
      "kimi-code": "connected",
      "copilot-cli": "connected"
    })
    expect(existsSync(join(kimiHome, "mcp.json"))).toBe(true)
    expect(existsSync(join(copilotHome, "mcp-config.json"))).toBe(true)
    expect(existsSync(f.file(...KIMI))).toBe(false)
    expect(existsSync(f.file(...COPILOT))).toBe(false)

    const empty = { ...f.host, env: { ...f.host.env, KIMI_CODE_HOME: "", COPILOT_HOME: "" } }
    expect(statuses(await connectAgents(empty, { dryRun: false }))).toMatchObject({
      "kimi-code": "not_installed",
      "copilot-cli": "not_installed"
    })
  })

  it("keeps the Copilot CLI's other servers and removes only qualithm", async () => {
    const f = fake({ copilot: true })
    put(
      f.file(...COPILOT),
      JSON.stringify({
        mcpServers: { playwright: { type: "local", command: "npx", tools: ["*"] } }
      })
    )
    expect(statuses(await connectAgents(f.host, { dryRun: false }))["copilot-cli"]).toBe(
      "connected"
    )
    expect(statuses(await disconnectAgents(f.host, { dryRun: false }))["copilot-cli"]).toBe(
      "removed"
    )
    expect(readJson(f.file(...COPILOT))).toEqual({
      mcpServers: { playwright: { type: "local", command: "npx", tools: ["*"] } }
    })
  })

  it("adds Zed's entry to its commented settings, keeping every comment and setting", async () => {
    const f = fake({ zed: true })
    const original = [
      "// Zed settings",
      "{",
      '  "theme": "One Dark", // my theme',
      '  "context_servers": {',
      '    "other": { "command": "x", "args": [] }',
      "  }",
      "}",
      ""
    ].join("\n")
    put(f.file(...ZED), original)
    expect(statuses(await connectAgents(f.host, { dryRun: false })).zed).toBe("connected")
    const connected = readFileSync(f.file(...ZED), "utf8")
    expect(connected).toContain("// Zed settings")
    expect(connected).toContain('"theme": "One Dark", // my theme')
    expect(connected).toContain('"other": { "command": "x", "args": [] }')
    expect(connected).toContain(`"command": ${JSON.stringify(QUALITHM)}`)
    expect(connected.split("\n").slice(0, 5).join("\n")).toBe(
      `${original.split("\n").slice(0, 4).join("\n")}\n    "other": { "command": "x", "args": [] },`
    )
    expect(statuses(await connectAgents(f.host, { dryRun: false })).zed).toBe("already_connected")
    expect(readFileSync(f.file(...ZED), "utf8")).toBe(connected)
    expect(statuses(await disconnectAgents(f.host, { dryRun: false })).zed).toBe("removed")
    const removed = readFileSync(f.file(...ZED), "utf8")
    expect(removed).toContain("// Zed settings")
    expect(removed).toContain('"other": { "command": "x", "args": [] }')
    expect(removed).not.toContain("qualithm")
    expect(removed).toBe(original)
  })

  it("creates Zed's settings when it has none, and plans it on a dry run", async () => {
    const f = fake({ zed: true })
    expect(statuses(await connectAgents(f.host, { dryRun: true })).zed).toBe("would_connect")
    expect(existsSync(f.file(...ZED))).toBe(false)
    expect(statuses(await connectAgents(f.host, { dryRun: false })).zed).toBe("connected")
    expect(readJson(f.file(...ZED))).toEqual({
      context_servers: { qualithm: { command: QUALITHM, args: ["mcp"] } }
    })
  })

  it.each([
    ["broken JSON", '{ "theme": '],
    ["context_servers that isn't an object", '{ "context_servers": [] }'],
    ["a top level that isn't an object", "[]"]
  ])("leaves Zed settings with %s alone and reports it", async (_, text) => {
    const f = fake({ zed: true })
    put(f.file(...ZED), text)
    const zed = (await connectAgents(f.host, { dryRun: false })).agents.find(
      (a) => a.agent === "zed"
    )
    expect(zed?.status).toBe("failed")
    expect(zed?.error).toMatch(/^zed settings .* can't be read as JSON with comments/)
    expect(readFileSync(f.file(...ZED), "utf8")).toBe(text)
  })

  it("finds Zed by its app bundle, under XDG_CONFIG_HOME on Linux and APPDATA on Windows", async () => {
    const mac = fake()
    mkdirSync(join(mac.root, "Applications", "Zed.app"), { recursive: true })
    expect(statuses(await connectAgents(mac.host, { dryRun: false })).zed).toBe("connected")

    const linux = fake({ platform: "linux" })
    const xdg = join(linux.root, "xdg")
    mkdirSync(join(xdg, "zed"), { recursive: true })
    const linuxHost = { ...linux.host, env: { ...linux.host.env, XDG_CONFIG_HOME: xdg } }
    expect(statuses(await connectAgents(linuxHost, { dryRun: false })).zed).toBe("connected")
    expect(existsSync(join(xdg, "zed", "settings.json"))).toBe(true)

    const win = fake({ platform: "win32" })
    const appData = join(win.root, "appdata")
    mkdirSync(join(appData, "Zed"), { recursive: true })
    const winHost = { ...win.host, env: { PATH: "", APPDATA: appData } }
    expect(statuses(await connectAgents(winHost, { dryRun: false })).zed).toBe("connected")
    expect(existsSync(join(appData, "Zed", "settings.json"))).toBe(true)
  })

  it("finds the Antigravity CLI's agy.cmd on Windows and Antigravity by its folder on Linux", async () => {
    const win = fake({ platform: "win32" })
    put(join(win.root, "bin", "agy.cmd"), "")
    const host = { ...win.host, env: { PATH: join(win.root, "bin"), PATHEXT: ".EXE;.CMD" } }
    expect(statuses(await connectAgents(host, { dryRun: false }))["antigravity-cli"]).toBe(
      "connected"
    )
    expect(readJson(win.file(...ANTIGRAVITY))).toEqual({
      mcpServers: { qualithm: { command: QUALITHM, args: ["mcp"] } }
    })

    rmSync(win.file(...ANTIGRAVITY))
    const linux = fake({ platform: "linux", antigravity: true })
    expect(statuses(await connectAgents(linux.host, { dryRun: false })).antigravity).toBe(
      "connected"
    )
  })

  it("leaves the retired Gemini CLI alone on connect, and removes its old entry on disconnect", async () => {
    const f = fake()
    const old = { theme: "Dracula", mcpServers: { qualithm: { command: "old", args: ["mcp"] } } }
    put(f.file(...GEMINI), JSON.stringify(old))
    expect(statuses(await connectAgents(f.host, { dryRun: false }))).not.toHaveProperty(
      "gemini-cli"
    )
    expect(readJson(f.file(...GEMINI))).toEqual(old)

    expect(statuses(await disconnectAgents(f.host, { dryRun: false }))["gemini-cli"]).toBe(
      "removed"
    )
    expect(readJson(f.file(...GEMINI))).toEqual({ theme: "Dracula", mcpServers: {} })
    expect(statuses(await disconnectAgents(f.host, { dryRun: false }))).not.toHaveProperty(
      "gemini-cli"
    )
  })
})

describe("connect", () => {
  it("connects every installed agent with an absolute command and no token", async () => {
    const f = fake(ALL)
    put(
      f.file(...DESKTOP),
      JSON.stringify({ theme: "dark", mcpServers: { other: { command: "x" } } })
    )
    const result = await connectAgents(f.host, { dryRun: false })
    expect(result.server).toEqual({ name: "qualithm", command: QUALITHM, args: ["mcp"] })
    expect(statuses(result)).toEqual({
      "claude-desktop": "connected",
      "claude-code": "connected",
      "chatgpt-desktop": "connected",
      "codex-cli": "connected",
      vscode: "connected",
      cursor: "connected",
      antigravity: "connected",
      "antigravity-cli": "connected",
      kiro: "connected",
      "kimi-code": "connected",
      "copilot-cli": "connected",
      zed: "connected"
    })
    expect(result.agents[2]).toMatchObject({ via: "codex-cli" })
    expect(readJson(f.file(...DESKTOP))).toEqual({
      theme: "dark",
      mcpServers: { other: { command: "x" }, qualithm: { command: QUALITHM, args: ["mcp"] } }
    })
    expect(f.calls).toEqual([
      ["claude", "mcp", "add", "--scope", "user", "qualithm", "--", QUALITHM, "mcp"],
      ["codex", "mcp", "add", "qualithm", "--", QUALITHM, "mcp"]
    ])
    expect(JSON.stringify(result)).not.toMatch(/token/i)
    expect(readdirSync(dirname(f.file(...DESKTOP)))).toEqual(["claude_desktop_config.json"])
    expect(readJson(f.file(...VSCODE))).toEqual({
      servers: { qualithm: { type: "stdio", command: QUALITHM, args: ["mcp"] } }
    })
    expect(readJson(f.file(...CURSOR))).toEqual({
      mcpServers: { qualithm: { command: QUALITHM, args: ["mcp"] } }
    })
  })

  it("changes nothing when run a second time", async () => {
    const f = fake(ALL)
    await connectAgents(f.host, { dryRun: false })
    const desktop = readFileSync(f.file(...DESKTOP), "utf8")
    const toml = readFileSync(f.file(".codex", "config.toml"), "utf8")
    const vscode = readFileSync(f.file(...VSCODE), "utf8")
    const cursor = readFileSync(f.file(...CURSOR), "utf8")
    f.calls.length = 0
    const again = await connectAgents(f.host, { dryRun: false })
    expect(Object.values(statuses(again))).toEqual(Array(12).fill("already_connected"))
    expect(readFileSync(f.file(...VSCODE), "utf8")).toBe(vscode)
    expect(readFileSync(f.file(...CURSOR), "utf8")).toBe(cursor)
    expect(f.calls).toEqual([])
    expect(readFileSync(f.file(...DESKTOP), "utf8")).toBe(desktop)
    expect(readFileSync(f.file(".codex", "config.toml"), "utf8")).toBe(toml)
  })

  it("updates an entry that starts a different qualithm and reports the old one", async () => {
    const f = fake({ desktop: true, claude: true, codex: true })
    const old = { command: "qualithm", args: ["mcp"], env: { QUALITHM_API_TOKEN: "qm_tok_secret" } }
    put(f.file(...DESKTOP), JSON.stringify({ mcpServers: { qualithm: old } }))
    put(f.file(".claude.json"), JSON.stringify({ mcpServers: { qualithm: old } }))
    put(
      f.file(".codex", "config.toml"),
      `[mcp_servers.qualithm]\ncommand = "/old/qualithm"\nargs = ["mcp"]\n`
    )
    const result = await connectAgents(f.host, { dryRun: false })
    const was = { command: "qualithm", args: ["mcp"], env: ["QUALITHM_API_TOKEN"] }
    expect(result.agents[0]).toMatchObject({ status: "connected", before: was })
    expect(result.agents[1]).toMatchObject({ status: "connected", before: was })
    expect(result.agents[3]).toMatchObject({
      status: "connected",
      before: { command: "/old/qualithm", args: ["mcp"] }
    })
    expect(JSON.stringify(result)).not.toContain("qm_tok_secret")
    expect(readFileSync(f.file(...DESKTOP), "utf8")).not.toContain("qm_tok_secret")
    expect(f.calls).toEqual([
      ["claude", "mcp", "remove", "--scope", "user", "qualithm"],
      ["claude", "mcp", "add", "--scope", "user", "qualithm", "--", QUALITHM, "mcp"],
      ["codex", "mcp", "remove", "qualithm"],
      ["codex", "mcp", "add", "qualithm", "--", QUALITHM, "mcp"]
    ])
  })

  it("edits config.toml directly for ChatGPT desktop without the CLI, keeping everything else", async () => {
    const f = fake({ chatgpt: true })
    const toml = f.file(".codex", "config.toml")
    put(
      toml,
      [
        'model = "o4"',
        "",
        "[mcp_servers.qualithm]",
        "command = 'qualithm'",
        'args = ["mcp"] # old',
        "",
        "[mcp_servers.qualithm.env]",
        'QUALITHM_API_TOKEN = "qm_tok_x"',
        "",
        "[mcp_servers.other]",
        'command = "other"',
        ""
      ].join("\n")
    )
    const result = await connectAgents(f.host, { dryRun: false })
    expect(result.agents[2]).toMatchObject({
      status: "connected",
      before: { command: "qualithm", args: ["mcp"], env: ["env"] },
      after: { command: QUALITHM, args: ["mcp"] }
    })
    expect(readFileSync(toml, "utf8")).toBe(
      `model = "o4"\n\n[mcp_servers.other]\ncommand = "other"\n\n[mcp_servers.qualithm]\ncommand = "${QUALITHM}"\nargs = ["mcp"]\n`
    )
    const again = await connectAgents(f.host, { dryRun: false })
    expect(again.agents[2]?.status).toBe("already_connected")
  })

  it("creates config.toml for ChatGPT desktop when there is none", async () => {
    const f = fake({ chatgpt: true })
    await connectAgents(f.host, { dryRun: false })
    expect(readFileSync(f.file(".codex", "config.toml"), "utf8")).toBe(
      `[mcp_servers.qualithm]\ncommand = "${QUALITHM}"\nargs = ["mcp"]\n`
    )
  })

  it("rewrites a qualithm table it can't read", async () => {
    const f = fake({ chatgpt: true })
    put(
      f.file(".codex", "config.toml"),
      '[mcp_servers."qualithm"]\ncommand = "\\q"\nargs = [\n  "mcp",\n]\nenv = { A = "b" }\n'
    )
    const result = await connectAgents(f.host, { dryRun: false })
    expect(result.agents[2]).toMatchObject({
      status: "connected",
      before: { command: "", args: [], env: ["env"] }
    })
  })

  it("treats an unreadable ~/.claude.json as having no entry", async () => {
    const f = fake({ claude: true })
    put(f.file(".claude.json"), "{not json")
    const result = await connectAgents(f.host, { dryRun: true })
    expect(result.agents[1]).toMatchObject({ status: "would_connect", before: null })
  })
})

describe("dry run", () => {
  it("shows every change and writes nothing", async () => {
    const f = fake(ALL)
    const result = await connectAgents(f.host, { dryRun: true })
    expect(Object.values(statuses(result))).toEqual(Array(12).fill("would_connect"))
    expect(result.agents[0]).toMatchObject({
      config: f.file(...DESKTOP),
      before: null,
      after: { command: QUALITHM, args: ["mcp"] }
    })
    expect(result.agents[1]?.commands).toEqual([
      ["claude", "mcp", "add", "--scope", "user", "qualithm", "--", QUALITHM, "mcp"]
    ])
    expect(f.calls).toEqual([])
    expect(existsSync(f.file(...DESKTOP))).toBe(false)
    expect(existsSync(f.file(".codex"))).toBe(false)
    expect(existsSync(f.file(...VSCODE))).toBe(false)
    expect(existsSync(f.file(...CURSOR))).toBe(false)
  })

  it("shows a removal and writes nothing", async () => {
    const f = fake({ desktop: true, chatgpt: true })
    await connectAgents(f.host, { dryRun: false })
    const before = readFileSync(f.file(...DESKTOP), "utf8")
    const result = await disconnectAgents(f.host, { dryRun: true })
    expect(statuses(result)).toMatchObject({
      "claude-desktop": "would_remove",
      "chatgpt-desktop": "would_remove"
    })
    expect(readFileSync(f.file(...DESKTOP), "utf8")).toBe(before)
  })
})

describe("disconnect", () => {
  it("removes the entry from every agent and leaves the rest", async () => {
    const f = fake(ALL)
    put(f.file(...DESKTOP), JSON.stringify({ mcpServers: { other: { command: "x" } } }))
    put(f.file(...VSCODE), JSON.stringify({ servers: { other: { command: "y" } }, inputs: [] }))
    put(f.file(...CURSOR), JSON.stringify({ mcpServers: { other: { command: "z" } } }))
    await connectAgents(f.host, { dryRun: false })
    f.calls.length = 0
    const result = await disconnectAgents(f.host, { dryRun: false })
    expect(Object.values(statuses(result))).toEqual(Array(12).fill("removed"))
    expect(readJson(f.file(...VSCODE))).toEqual({
      servers: { other: { command: "y" } },
      inputs: []
    })
    expect(readJson(f.file(...CURSOR))).toEqual({ mcpServers: { other: { command: "z" } } })
    expect(readJson(f.file(...DESKTOP))).toEqual({ mcpServers: { other: { command: "x" } } })
    expect(f.calls).toEqual([
      ["claude", "mcp", "remove", "--scope", "user", "qualithm"],
      ["codex", "mcp", "remove", "qualithm"]
    ])
    const again = await disconnectAgents(f.host, { dryRun: false })
    expect(Object.values(statuses(again))).toEqual(Array(12).fill("not_connected"))
  })

  it("reports ChatGPT desktop as not connected when its config has no qualithm table", async () => {
    const f = fake({ chatgpt: true })
    const result = await disconnectAgents(f.host, { dryRun: false })
    expect(result.agents[2]?.status).toBe("not_connected")
    expect(existsSync(f.file(".codex"))).toBe(false)
  })

  it("removes a qualithm entry Claude desktop can't read", async () => {
    const f = fake({ desktop: true })
    put(f.file(...DESKTOP), JSON.stringify({ mcpServers: { qualithm: "junk" } }))
    const result = await disconnectAgents(f.host, { dryRun: false })
    expect(result.agents[0]).toMatchObject({ status: "removed", before: { command: "", args: [] } })
    expect(readJson(f.file(...DESKTOP))).toEqual({ mcpServers: {} })
  })

  it("removes the entry an earlier release wrote for the Codex app", async () => {
    const f = fake()
    mkdirSync(join(f.root, "Applications", "Codex.app"), { recursive: true })
    put(f.file(".codex", "config.toml"), `[mcp_servers.qualithm]\ncommand = "${QUALITHM}"\n`)
    expect(statuses(await connectAgents(f.host, { dryRun: true }))["chatgpt-desktop"]).toBe(
      "not_installed"
    )
    const result = await disconnectAgents(f.host, { dryRun: false })
    expect(result.agents[2]).toMatchObject({ agent: "chatgpt-desktop", status: "removed" })
    expect(readFileSync(f.file(".codex", "config.toml"), "utf8")).toBe("")
  })

  it("removes ChatGPT desktop's table directly without the CLI", async () => {
    const f = fake({ chatgpt: true })
    await connectAgents(f.host, { dryRun: false })
    const result = await disconnectAgents(f.host, { dryRun: false })
    expect(result.agents[2]?.status).toBe("removed")
    expect(readFileSync(f.file(".codex", "config.toml"), "utf8")).toBe("")
  })
})

describe("failures", () => {
  it("reports an agent CLI that fails and carries on with the others", async () => {
    const f = fake({ desktop: true, claude: true, codex: true, chatgpt: true, fail: "claude" })
    const result = await connectAgents(f.host, { dryRun: false })
    expect(result.agents[1]).toMatchObject({
      status: "failed",
      error: "claude mcp add exited 1: claude: something broke"
    })
    expect(statuses(result)).toMatchObject({
      "claude-desktop": "connected",
      "codex-cli": "connected"
    })
  })

  it("reports a failing CLI that printed nothing", async () => {
    const f = fake({ claude: true })
    f.host.exec = async () => Promise.resolve({ code: 2, stdout: "", stderr: "" })
    const result = await connectAgents(f.host, { dryRun: false })
    expect(result.agents[1]?.error).toBe("claude mcp add exited 2")
  })

  it("refuses a malformed claude_desktop_config.json and leaves it alone", async () => {
    for (const text of ["{oops", "[]", '{"mcpServers": 3}']) {
      const f = fake({ desktop: true })
      put(f.file(...DESKTOP), text)
      const result = await connectAgents(f.host, { dryRun: false })
      expect(result.agents[0]).toMatchObject({ status: "failed" })
      expect(result.agents[0]?.error).toMatch(/^claude desktop config .* isn't plain JSON/)
      expect(readFileSync(f.file(...DESKTOP), "utf8")).toBe(text)
    }
  })

  it("refuses a VS Code mcp.json whose servers aren't an object and leaves it alone", async () => {
    const f = fake({ vscode: true, cursor: true })
    put(f.file(...VSCODE), '{"servers": 3}')
    const result = await connectAgents(f.host, { dryRun: false })
    expect(result.agents[4]?.error).toMatch(/^vs code config .* isn't plain JSON/)
    expect(result.agents[5]?.status).toBe("connected")
    expect(readFileSync(f.file(...VSCODE), "utf8")).toBe('{"servers": 3}')
  })

  it("fails one agent when its config can't be written", async () => {
    const f = fake({ chatgpt: true })
    put(f.file(".codex"), "a file, not a folder")
    const result = await connectAgents(f.host, { dryRun: false })
    expect(result.agents[2]).toMatchObject({ status: "failed" })
    expect(result.agents[2]?.error).toMatch(/^chatgpt desktop: /)
  })

  it("passes a failure the Codex CLI had on to the app it covers", async () => {
    const f = fake({ codex: true, chatgpt: true, fail: "codex" })
    const result = await connectAgents(f.host, { dryRun: false })
    expect(result.agents[2]).toMatchObject({ status: "failed", via: "codex-cli" })
  })
})

describe.skipIf(process.platform === "win32")("config file modes", () => {
  const modeOf = (path: string): number => statSync(path).mode & 0o777
  let umask: number

  beforeEach(() => {
    umask = process.umask(0o022)
  })

  afterEach(() => {
    process.umask(umask)
  })

  it("creates a config only its owner can read", async () => {
    const f = fake({ cursor: true })
    await connectAgents(f.host, { dryRun: false })
    expect(modeOf(f.file(...CURSOR))).toBe(0o600)
  })

  it.each([0o600, 0o644, 0o664])("keeps an existing config's mode %o", async (mode) => {
    const f = fake({ cursor: true })
    put(f.file(...CURSOR), "{}")
    chmodSync(f.file(...CURSOR), mode)
    await connectAgents(f.host, { dryRun: false })
    expect(modeOf(f.file(...CURSOR))).toBe(mode)
  })
})

describe("execRunner", () => {
  it("runs a program and collects its output and exit code", async () => {
    const script = join(root, "fake-claude")
    put(script, '#!/bin/sh\necho "args: $*"\necho oops >&2\nexit 3\n')
    chmodSync(script, 0o755)
    const result = await execRunner("darwin")(script, ["mcp", "add"])
    expect(result).toEqual({ code: 3, stdout: "args: mcp add\n", stderr: "oops\n" })
  })

  it("reports a program that can't start as exit 1", async () => {
    const result = await execRunner("linux")(join(root, "missing"), [])
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/ENOENT/)
  })

  it("exits 0 for a program that succeeds", async () => {
    const script = join(root, "ok")
    put(script, "#!/bin/sh\nexit 0\n")
    chmodSync(script, 0o755)
    expect((await execRunner("linux")(script, [])).code).toBe(0)
  })
})

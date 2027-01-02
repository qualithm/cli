import { describe, expect, it } from "vitest"

import { run } from "../../cli.ts"
import { callTool } from "../../mcp.ts"
import { Session } from "../../platform.ts"
import { textsOf } from "../../text.ts"
import { createAuthority } from "../../tools/authorities.ts"
import { createEnrollment } from "../../tools/enrollments.ts"
import { capture, DEFAULT_ROUTES, fakePlatform } from "./fake-platform.ts"

describe("authority list", () => {
  it("prints a table", async () => {
    const c = capture()
    expect(await run(["authorities", "ls"], c.io)).toBe(0)
    expect(c.out()).toMatch(/^ID\s+NAME\s+KIND\s+STATUS\s+FINGERPRINT\nca_1\s+fleet\s+platform/)
  })

  it("prints one envelope line with --json", async () => {
    const c = capture()
    expect(await run(["authority", "list", "--json"], c.io)).toBe(0)
    expect(JSON.parse(c.out())).toMatchObject({ ok: true, data: { items: [{ id: "ca_1" }] } })
  })
})

describe("authority create", () => {
  it("registers a platform authority by default", async () => {
    const c = capture()
    expect(await run(["authority", "register", "--name", "fleet"], c.io)).toBe(0)
    expect(c.out()).toBe("authority ca_1 (fleet) registered\n")
    expect(c.requests.at(-1)).toMatchObject({
      method: "POST",
      body: { name: "fleet", kind: "platform" }
    })
  })

  it("plans a platform authority on a dry run", async () => {
    const c = capture()
    const args = ["authority", "create", "--name", "fleet", "--kind", "platform"]
    expect(await run([...args, "--dry-run", "--json"], c.io)).toBe(0)
    expect(JSON.parse(c.out())).toEqual({
      ok: true,
      dryRun: true,
      action: {
        method: "POST",
        path: "/v1/teams/team_1/authorities",
        body: { name: "fleet", kind: "platform" }
      }
    })
  })

  it.each([
    [["authority", "create"], "qualithm: --name is required\n", 2],
    [
      ["authority", "create", "--name", "x", "--kind", "byo"],
      "qualithm: bring-your-own (byo) authorities are withdrawn: omit --kind to create a platform authority\n",
      2
    ],
    [["authority", "create", "--name", "x", "--kind", "other"], /^qualithm: kind: /, 2],
    [["authority", "create", "--name", "x", "--cert-file", "ca.pem"], /^qualithm: .*cert-file/, 2]
  ] as const)("refuses %j", async (args, message, code) => {
    const c = capture()
    expect(await run([...args], c.io)).toBe(code)
    expect(c.err()).toMatch(message)
  })

  it("refuses byo over MCP too", async () => {
    const { fetch, requests } = fakePlatform()
    const result = await callTool(
      createAuthority,
      () => new Session({ token: "qm_tok_x", fetch }),
      {
        name: "own",
        kind: "byo"
      }
    )
    expect(result).toMatchObject({ ok: false, code: "usage", message: /^kind: / })
    expect(requests).toHaveLength(0)
  })
})

describe("authority revoke", () => {
  it("revokes by id", async () => {
    const c = capture()
    expect(await run(["authority", "rm", "ca_1"], c.io)).toBe(0)
    expect(c.out()).toBe("authority ca_1 revoked\n")
  })

  it("requires an id", async () => {
    const c = capture()
    expect(await run(["authority", "revoke"], c.io)).toBe(2)
    expect(c.err()).toBe("qualithm: authority id is required\n")
  })
})

describe("enrollment", () => {
  it("lists claim codes", async () => {
    const c = capture()
    expect(await run(["enrollments", "list"], c.io)).toBe(0)
    expect(c.out()).toMatch(/\nenr_1\s+spc_1\s+-\s+pending\s+2026-10-02T00:00:00.000Z\n$/)
  })

  it("creates a claim code and shows it once", async () => {
    const c = capture()
    const args = ["enrollment", "new", "--scope", "spc_1", "--label", "lab"]
    expect(await run([...args, "--expires-minutes", "60"], c.io)).toBe(0)
    expect(c.out()).toBe(
      "claim code enr_1 created for scope spc_1\nclaim code (shown once): QM-1234\n" +
        "\nto connect a board, fill in its Wi-Fi network, then save this on it as qualithm-setup.json:\n" +
        '{\n  "provisioningUrl": "https://api.example.com",\n' +
        '  "wifi": {\n    "ssid": "<your-ssid>",\n    "passphrase": "<your-password>"\n  },\n' +
        '  "claimCode": "QM-1234"\n}\n' +
        "\nWait for a board to use it:  qualithm enrollment wait enr_1\n"
    )
    expect(c.requests.at(-1)?.body).toEqual({
      scopeId: "spc_1",
      label: "lab",
      expiresInMinutes: 60
    })
  })

  it("gives the same setup file in its JSON and to an agent", async () => {
    const provisioningUrl = "https://api.example.com"
    const wifi = { ssid: "<your-ssid>", passphrase: "<your-password>" }
    const values = {
      code: "QM-1234",
      provisioningUrl,
      setup: {
        instruction: textsOf("messages-commands")["claim-code-setup"],
        file: "qualithm-setup.json",
        contents: { provisioningUrl, wifi, claimCode: "QM-1234" }
      }
    }
    const c = capture()
    expect(await run(["enrollment", "create", "--scope", "spc_1", "--json"], c.io)).toBe(0)
    expect(JSON.parse(c.out())).toMatchObject({ ok: true, data: values })
    const session = new Session({ token: "qm_tok_x", fetch: fakePlatform().fetch })
    expect(await callTool(createEnrollment, () => session, { scopeId: "spc_1" })).toMatchObject({
      ok: true,
      data: values
    })
  })

  it("keeps an address that already has its scheme", async () => {
    const provisioningUrl = "http://localhost:3000"
    const session = new Session({
      token: "qm_tok_x",
      fetch: fakePlatform({
        ...DEFAULT_ROUTES,
        "POST /v1/teams/team_1/enrollments": {
          status: 201,
          body: { data: { enrollment: { id: "enr_1" }, code: "QM-1234", provisioningUrl } }
        }
      }).fetch
    })
    expect(await callTool(createEnrollment, () => session, { scopeId: "spc_1" })).toMatchObject({
      data: { provisioningUrl }
    })
  })

  it("sends only the scope when nothing else is given", async () => {
    const c = capture()
    expect(await run(["enrollment", "create", "--scope", "spc_1"], c.io)).toBe(0)
    expect(c.requests.at(-1)?.body).toEqual({ scopeId: "spc_1" })
  })

  it("requires a scope", async () => {
    const c = capture()
    expect(await run(["enrollment", "create"], c.io)).toBe(2)
    expect(c.err()).toBe("qualithm: --scope is required\n")
  })

  it("revokes by id, and plans it on a dry run", async () => {
    const c = capture()
    expect(await run(["enrollment", "delete", "enr_1"], c.io)).toBe(0)
    expect(c.out()).toBe("claim code enr_1 revoked\n")
    const dry = capture()
    expect(await run(["enrollment", "revoke", "enr_1", "--dry-run"], dry.io)).toBe(0)
    expect(dry.out()).toBe(
      "Nothing was changed. This would:\n\n  DELETE /v1/teams/team_1/enrollments/enr_1\n"
    )
  })
})

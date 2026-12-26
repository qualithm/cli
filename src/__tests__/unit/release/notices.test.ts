import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { platformManifest } from "../../../release/build.ts"
import {
  bundledPackages,
  type Notice,
  NOTICES_FILE,
  noticesText,
  readNotice
} from "../../../release/notices.ts"
import { TARGETS } from "../../../release/packages.ts"

const runtime: Notice = { name: "Bun", version: "1.0.0", license: "MIT", text: "bun text" }

describe("bundledPackages", () => {
  it("names each package's own folder once, scoped, nested or on Windows", () => {
    expect(
      bundledPackages([
        "src/bin/qualithm.ts",
        "node_modules/zod/index.js",
        "node_modules/zod/v4/core.js",
        "../cli/node_modules/@scope/sdk/dist/a.js",
        "node_modules/@scope/sdk/node_modules/ajv/lib/ajv.js",
        "node_modules\\yaml\\dist\\index.js"
      ])
    ).toEqual([
      "../cli/node_modules/@scope/sdk",
      "node_modules/@scope/sdk/node_modules/ajv",
      "node_modules/yaml",
      "node_modules/zod"
    ])
  })
})

describe("readNotice", () => {
  let folder = ""
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "notice-"))
    mkdirSync(join(folder, "lib"))
    writeFileSync(
      join(folder, "package.json"),
      JSON.stringify({ name: "a", version: "1.2.3", license: "Apache-2.0" })
    )
  })
  afterEach(() => {
    rmSync(folder, { recursive: true })
  })

  it("joins the license and notice files", () => {
    writeFileSync(join(folder, "NOTICE"), "made by someone\n")
    writeFileSync(join(folder, "LICENSE.md"), "the terms\n")
    expect(readNotice(folder)).toEqual({
      name: "a",
      version: "1.2.3",
      license: "Apache-2.0",
      text: "the terms\n\nmade by someone"
    })
  })

  it("refuses a package with none", () => {
    expect(() => readNotice(folder)).toThrow("a@1.2.3 is bundled but has no license file")
  })
})

describe("noticesText", () => {
  it("lists the runtime, then each package once by name, without our own", () => {
    const notice = (name: string): Notice => ({
      name,
      version: "1.0.0",
      license: "MIT",
      text: `${name} text`
    })
    const text = noticesText(
      [notice("zod"), notice("ajv"), notice("ajv"), notice("@qualithm/platform")],
      runtime
    )
    expect(text.match(/^\S+ 1\.0\.0$/gm)).toEqual(["Bun 1.0.0", "ajv 1.0.0", "zod 1.0.0"])
    expect(text).toContain("License: MIT")
    expect(text).toContain("ajv text")
  })
})

describe("platformManifest", () => {
  it("publishes the notices beside the binary", () => {
    const main = { name: "@qualithm/cli", version: "1.0.0" }
    for (const target of TARGETS) {
      expect(platformManifest(target, "1.0.0", main).files).toContain(NOTICES_FILE)
    }
  })
})

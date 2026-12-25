import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { legalPagesIn, type LegalText, sentenceHashes } from "../../../scripts/legal-text.ts"

const ROOT = join(import.meta.dirname, "../../..")

const legal = JSON.parse(
  readFileSync(join(ROOT, "src/__tests__/legal-text.json"), "utf8")
) as LegalText

function filesUnder(path: string): string[] {
  return statSync(path).isDirectory()
    ? readdirSync(path).flatMap((name) => filesUnder(join(path, name)))
    : [path]
}

/** Every legal page a file under these paths holds text of. */
function copies(root: string, paths: readonly string[]): string[] {
  return paths
    .flatMap((path) => filesUnder(join(root, path)))
    .flatMap((file) =>
      legalPagesIn(readFileSync(file, "utf8"), legal).map(
        ({ page, phrase }) => `${relative(root, file)} holds ${page}: "${phrase}"`
      )
    )
}

describe("legal text", () => {
  // Built here rather than read from dist, which may be missing or out of date.
  let built = ""
  beforeAll(() => {
    built = mkdtempSync(join(tmpdir(), "legal-text-"))
    execFileSync(process.execPath, [
      join(ROOT, "node_modules/typescript/bin/tsc"),
      "-p",
      join(ROOT, "tsconfig.build.json"),
      "--outDir",
      join(built, "dist")
    ])
  }, 120_000)
  afterAll(() => {
    rmSync(built, { recursive: true, force: true })
  })

  it("is linked to, never copied, in the source and in everything the package ships", () => {
    const { files } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      files: string[]
    }
    expect(files).toEqual(expect.arrayContaining(["dist", "README.md", "LICENSE"]))
    expect(copies(ROOT, ["src", ...files.filter((path) => path !== "dist")])).toEqual([])
    expect(filesUnder(join(built, "dist")).length).toBeGreaterThan(50)
    expect(copies(built, ["dist"])).toEqual([])
  })

  it("covers every legal page", () => {
    expect(Object.keys(legal)).toEqual([
      "acceptable-use-policy",
      "cookie-policy",
      "data-processing-addendum",
      "privacy-policy",
      "refunds",
      "responsible-disclosure",
      "service-level-agreement",
      "sub-processors",
      "terms-of-service"
    ])
    for (const hashes of Object.values(legal)) {
      expect(hashes.length).toBeGreaterThan(3)
    }
  })
})

describe("legalPagesIn", () => {
  const page = `import { X } from "x"

## Made-up notice

You may keep a **blue teapot** on any [garden wall](/legal/walls) you own, but
not after midnight. Short one.

- Each teapot holds {X.cups} cups, and its owner’s neighbours may ask for one of them politely.
`
  const pages: LegalText = { teapots: sentenceHashes(page) }

  it.each([
    ["Markdown", "you may keep a blue teapot on any [garden wall](https://x.test) you own"],
    ["a wrapped comment", " * You may keep a blue\n * teapot on any garden\n * wall you own"],
    ["a string with line breaks", String.raw`"You may keep a blue\nteapot on any garden wall"`],
    ["the words after a filled-in value", "9 cups, and its owner's neighbours may ask for one of"]
  ])("finds a copied sentence in %s", (_, text) => {
    expect(legalPagesIn(`before ${text} after`, pages).map((found) => found.page)).toEqual([
      "teapots"
    ])
  })

  it("passes a link, the page's title and a sentence too short to tell", () => {
    expect(pages.teapots).toHaveLength(2)
    const text = "Read the [Made-up notice](https://qualithm.com/legal/teapots). Short one."
    expect(legalPagesIn(text, pages)).toEqual([])
  })
})

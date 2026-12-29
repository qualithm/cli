import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import ts from "typescript"
import { describe, expect, it } from "vitest"

import { NO_SERIAL } from "../../board/native.ts"
import { CliError } from "../../envelope.ts"
import { textsOf } from "../../text.ts"

const SRC = join(import.meta.dirname, "../..")

/** Written for whoever maintains this repo, or not written by hand: no one using the CLI reads it. */
const EXEMPT = [
  /^__tests__\//,
  /^_hub\//,
  /^eval\//,
  /^release\/(build|notices)\.ts$/,
  /^tools\/coverage\.ts$/,
  /^commands\/parity\.ts$/
]

/** Python for a board, scripts for the OS, and HTML. */
const PROGRAM =
  /\bimport \w|\bprint\(|\bos\.rename\(|\bPnpDevice|\bInstanceId|\busing System|<\/?\w+[ >]/

/** Words that stay in code. */
const FIXED = new Set([
  // Part of the core's protocol: another version of the CLI matches them.
  "request is not json",
  "bad request{}: {}",
  "bad request at verb:",
  "invalid",
  NO_SERIAL,
  // What a board's prompt and the OS's tools print.
  "raw REPL; CTRL-B to exit\r\n>",
  "soft reboot\r\n",
  "USB Serial Number",
  "BSD Name",
  "Preferred networks on",
  "AirPort network password",
  "Application Support",
  // Product names.
  "Claude desktop",
  "Claude Code",
  "ChatGPT desktop",
  "Codex CLI",
  "VS Code",
  "Visual Studio Code.app",
  "Grok Build",
  "Grok Build.app",
  "Antigravity CLI",
  "Gemini CLI",
  "Kimi Code CLI",
  "Copilot CLI",
  // Names the CLI gives what it stores: its keychain entry and a deploy's claim code.
  "Qualithm CLI sign-in",
  "qualithm deploy",
  // Formats: the envelope, a content type, a dry run's request and the version a script reads.
  "{ok, code?, message?, dryRun?, data?}",
  "text/html; charset=utf-8",
  "  body: {}\n",
  "qualithm {}\n"
])

/** What a literal says, with `{}` for each value. */
function said(node: ts.Node): string | undefined {
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join("")
  }
  return ts.isStringLiteralLike(node) ? node.text : undefined
}

/** Whether a text is prose: two words in a row, other than a table's heading or a program. */
function isProse(text: string): boolean {
  return /[a-z]{2,}[,:;.]? +\(?[a-z]{2,}/i.test(text) && /[a-z]/.test(text) && !PROGRAM.test(text)
}

/** Whether a call's first argument is read by a person or an agent, so one word there counts. */
function speaks(node: ts.Node): node is ts.CallExpression | ts.NewExpression {
  if (ts.isNewExpression(node)) {
    return node.expression.getText().endsWith("Error")
  }
  return (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.SuperKeyword ||
      node.expression.getText() === "fillText" ||
      (ts.isPropertyAccessExpression(node.expression) &&
        ["describe", "stderr", "stdout"].includes(node.expression.name.text)))
  )
}

/**
 * The messages a source file writes in its own words, not the synced text's.
 *
 * @param code - the source
 * @returns each message, with its line
 */
function ownWords(code: string): string[] {
  const file = ts.createSourceFile("source.ts", code, ts.ScriptTarget.Latest, true)
  const found = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) {
      return
    }
    const text = said(node)
    if (text !== undefined && !FIXED.has(text)) {
      const message = speaks(node.parent) && node.parent.arguments?.[0] === node
      const words = text.replace(/^\s*qualithm: /, "")
      if (isProse(words) || (message && /[a-z]{2}/i.test(words))) {
        const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1
        found.add(`${String(line)}: ${text}`)
      }
    }
    node.forEachChild(visit)
  }
  visit(file)
  return [...found]
}

describe("messages", () => {
  it("are found when written in code, wherever they sit", () => {
    const own = [
      'throw new CliError("cancelled")',
      "io.stderr(`qualithm: left ${name}\\n`)",
      'const command = { refuse: "use the app" }',
      "lines.push(`the board ${name} is gone`)",
      'const lost = (): string => "the board is gone"',
      'await waitFor(config, "the board did not come back", find)',
      'fillText("lost {name}", { name })',
      'z.string().regex(/a/, "must be lowercase")',
      'process.stderr.write(gone ? "no board" : texts.gone)'
    ]
    expect(ownWords(own.join("\n"))).toEqual([
      "1: cancelled",
      "2: qualithm: left {}\n",
      "3: use the app",
      "4: the board {} is gone",
      "5: the board is gone",
      "6: the board did not come back",
      "7: lost {name}",
      "8: must be lowercase",
      "9: no board"
    ])
  })

  it("may hold synced text, values, headings and layout", () => {
    const code = [
      'throw new CliError(fillText(texts["port-in-use"], { path }), "conflict")',
      "throw new CliError(`${field}: ${detail}`)",
      "io.stderr(`qualithm: ${message}\\n\\n${USAGE}`)",
      'table([["LAST SEEN", "ERROR CODES"]])',
      'await run("import os\\nprint(os.uname())")'
    ].join("\n")
    expect(ownWords(code)).toEqual([])
  })

  it("all come from the synced text", () => {
    const own = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => path.endsWith(".ts") && !EXEMPT.some((exempt) => exempt.test(path)))
      .flatMap((path) =>
        ownWords(readFileSync(join(SRC, path), "utf8")).map((message) => `${path}:${message}`)
      )
    expect(own, "write it in the content hub, then use its key").toEqual([])
  })

  it("fail the build when shown without their values, or under an unknown key", () => {
    const texts = textsOf("messages-board")
    // @ts-expect-error -- path has no value
    expect(new CliError(texts["port-in-use"]).message).toContain("{path}")
    // @ts-expect-error -- no such text
    expect(texts["port-on-fire"]).toBeUndefined()
  })
})

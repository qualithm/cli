#!/usr/bin/env bun
/**
 * Checks that every `management` operation in the platform's OpenAPI document has a
 * `qualithm mcp` tool or a tracked gap. Platform CI runs it on the spec it builds:
 *
 *   bun run route-coverage <openapi.json> [--new-since <base.json>]
 *
 * With `--new-since`, it fails only on the operations the head spec adds over the base spec, so a
 * cli entry that lands ahead of its route doesn't fail other platform changes.
 */
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { newOperationCoverage, routeCoverage, specOperations } from "../src/tools/coverage.ts"
import { TOOLS, UNTOOLED_OPERATIONS } from "../src/tools/index.ts"

const USAGE = "route-coverage: usage: route-coverage <openapi.json> [--new-since <base.json>]\n"

let path: string | undefined
let base: string | undefined
try {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: { "new-since": { type: "string" } },
    allowPositionals: true
  })
  path = positionals.length === 1 ? positionals[0] : undefined
  base = values["new-since"]
} catch {
  path = undefined
}
if (path === undefined) {
  process.stderr.write(USAGE)
  process.exit(2)
}

function readSpec(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch (error) {
    process.stderr.write(
      `route-coverage: can't read ${file}: ${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exit(2)
  }
}

const spec = readSpec(path)
function newProblems(baseSpec: unknown): string[] {
  const { problems, notes } = newOperationCoverage(baseSpec, spec, TOOLS, UNTOOLED_OPERATIONS)
  for (const note of notes) {
    process.stdout.write(`route-coverage: note: ${note}\n`)
  }
  return problems
}
const problems =
  base === undefined ? routeCoverage(spec, TOOLS, UNTOOLED_OPERATIONS) : newProblems(readSpec(base))
for (const problem of problems) {
  process.stderr.write(`route-coverage: ${problem}\n`)
}
if (problems.length > 0) {
  process.exit(1)
}
const management = [...specOperations(spec).values()].filter(
  (audience) => audience === "management"
)
process.stdout.write(
  `route coverage ok${base === undefined ? "" : " for new operations"}: ${String(management.length)} management operations, ${String(Object.keys(UNTOOLED_OPERATIONS).length)} tracked as untooled\n`
)

#!/usr/bin/env node
// Runs the compiled qualithm binary from this platform's package, which npm installs as an
// optional dependency. On a platform no release covers, it runs the JavaScript build instead.
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const name = process.platform === "win32" ? "qualithm.exe" : "qualithm"
let binary
try {
  binary = require.resolve(`@qualithm/cli-${process.platform}-${process.arch}/bin/${name}`)
} catch {
  binary = undefined
}

if (binary === undefined) {
  await import("../dist/bin/qualithm.js")
} else {
  const result = spawnSync(binary, process.argv.slice(2), { stdio: "inherit" })
  if (result.error !== undefined) {
    process.stderr.write(`qualithm: ${result.error.message}\n`)
    process.exit(1)
  }
  if (result.signal !== null) {
    process.kill(process.pid, result.signal)
  }
  process.exit(result.status ?? 1)
}

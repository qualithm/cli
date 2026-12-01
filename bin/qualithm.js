#!/usr/bin/env node
// Runs the compiled qualithm binary from this platform's package, which npm installs as an
// optional dependency. On a platform no release covers, or where the binary can't start, it runs
// the JavaScript build instead.
import { spawn } from "node:child_process"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const name = process.platform === "win32" ? "qualithm.exe" : "qualithm"
let binary
try {
  binary = require.resolve(`@qualithm/cli-${process.platform}-${process.arch}/bin/${name}`)
} catch {
  binary = undefined
}

async function fallback() {
  await import("../dist/bin/qualithm.js")
}

if (binary === undefined) {
  await fallback()
} else {
  const child = spawn(binary, process.argv.slice(2), { stdio: "inherit" })
  // The binary handles these itself; the launcher passes them on and waits for it to exit.
  const forward = ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => {
    const handler = () => {
      child.kill(signal)
    }
    process.on(signal, handler)
    return () => process.off(signal, handler)
  })
  child.on("error", (error) => {
    forward.forEach((off) => off())
    if (error.code === "ENOENT" || error.code === "EACCES") {
      fallback().catch((reason) => {
        process.stderr.write(`qualithm: ${String(reason)}\n`)
        process.exit(1)
      })
      return
    }
    process.stderr.write(`qualithm: ${error.message}\n`)
    process.exit(1)
  })
  child.on("exit", (code, signal) => {
    forward.forEach((off) => off())
    if (signal !== null) {
      process.kill(process.pid, signal)
      return
    }
    process.exit(code ?? 1)
  })
}

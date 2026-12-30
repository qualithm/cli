/**
 * Check that this computer's real keychain stores, replaces, reads and deletes a sign-in, with a
 * made-up one, so no account is needed and a real sign-in is never touched. Unit tests fake the
 * keychain, so run it on the OS a change to `src/auth/store.ts` affects. CI runs it on Windows,
 * through `scripts/windows/check-keychain.ps1`.
 *
 *   bun run scripts/check-keychain.ts
 *
 * To check a computer without Bun, compile it first with
 * `bun build --compile --target=bun-windows-arm64 scripts/check-keychain.ts --outfile check-keychain.exe`.
 */
import { keychainStore, type StoredLogin } from "../src/auth/store.ts"

/** An origin no API has: `.invalid` never resolves, so no real sign-in is stored under it. */
const ORIGIN = "https://keychain-check.invalid"

const login = (n: number): StoredLogin => ({
  accessToken: `check-access-${String(n)}`,
  refreshToken: `check-refresh-${String(n)}-é"'$`,
  expiresAt: 1_800_000_000_000 + n,
  scope: "viewer"
})

const store = keychainStore()

async function step(name: string, run: () => Promise<boolean>): Promise<boolean> {
  const started = performance.now()
  let ok = false
  let detail = "unexpected value"
  try {
    ok = await run()
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error)
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  console.log(`${ok ? "ok" : "FAILED"}  ${name}  ${seconds} s${ok ? "" : `  ${detail}`}`)
  return ok
}

const same = async (want: StoredLogin | undefined): Promise<boolean> =>
  JSON.stringify(await store.read(ORIGIN)) === JSON.stringify(want)
const done = async (work: Promise<void>): Promise<boolean> => work.then(() => true)

const results = [
  await step("nothing stored yet", async () => same(undefined)),
  await step("store", async () => done(store.write(ORIGIN, login(1)))),
  await step("read it back", async () => same(login(1))),
  await step("replace", async () => done(store.write(ORIGIN, login(2)))),
  await step("read the new one", async () => same(login(2))),
  await step("delete", async () => done(store.clear(ORIGIN))),
  await step("nothing left", async () => same(undefined)),
  await step("delete a missing one", async () => done(store.clear(ORIGIN)))
]
process.exit(results.every(Boolean) ? 0 : 1)

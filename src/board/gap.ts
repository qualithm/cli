import { CliError } from "../envelope.ts"
import type { Board } from "./pico.ts"
import { PortClosedError } from "./serial.ts"

/**
 * How long a board may be missing before that is believed. A wiped ESP32 on its own USB restarts
 * every few seconds and is off USB for a moment each time (qualithm/pm#8431).
 */
export const GAP_TIMEOUT_MS = 3000

export type GapConfig = {
  poll_ms: number
  sleep: (ms: number) => Promise<void>
}

/**
 * Runs `attempt` until it succeeds, fails for another reason than the board being off USB, or the
 * gap has lasted too long.
 *
 * @param config - the timings
 * @param isGap - whether an error may only mean that the board is off USB for a moment
 * @param attempt - what to try
 * @returns what `attempt` returned
 * @throws the last error once the board has been missing for `GAP_TIMEOUT_MS`
 */
export async function acrossGap<T>(
  config: GapConfig,
  isGap: (error: unknown) => boolean,
  attempt: () => Promise<T>
): Promise<T> {
  const deadline = Date.now() + GAP_TIMEOUT_MS
  // Bounded by count too, so a test whose sleep returns at once doesn't spin.
  for (let left = Math.ceil(GAP_TIMEOUT_MS / Math.max(config.poll_ms, 1)); ; left -= 1) {
    try {
      return await attempt()
    } catch (error) {
      if (!isGap(error) || left <= 0 || Date.now() >= deadline) {
        throw error
      }
      await config.sleep(config.poll_ms)
    }
  }
}

/** A port that is missing or closed as it was opened, but not one another program holds. */
export const isPortGap = (error: unknown): boolean =>
  error instanceof PortClosedError || (error instanceof CliError && error.code === "not_found")

/**
 * Lists the boards and picks one, listing again while the one asked for is missing.
 *
 * @param config - how to list, and the timings
 * @param pick - picks a board, or throws `not_found` when it isn't listed
 * @returns the board
 * @throws {CliError} what `pick` threw last
 */
export async function findBoard<T>(
  config: GapConfig & { list: () => Promise<Board[]> },
  pick: (boards: Board[]) => T
): Promise<T> {
  return acrossGap(
    config,
    (error) => error instanceof CliError && error.code === "not_found",
    async () => pick(await config.list())
  )
}

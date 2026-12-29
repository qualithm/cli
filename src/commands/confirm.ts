import { CliError } from "../envelope.ts"
import { textsOf } from "../text.ts"
import { type Terminal, terminalAsk } from "./ask.ts"
import type { ToolCommand } from "./command.ts"

const texts = textsOf("messages-commands")

/** The terminal a person may be at: where they type, and whether they see what a command prints. */
export type PersonTerminal = {
  input: Terminal["input"]
  /** Whether stdout is a terminal, so not a pipe or a file. */
  outputIsTTY: boolean
}

/** What decides whether to ask before a delete. */
export type ConfirmConfig = {
  terminal?: PersonTerminal
  env: Readonly<Record<string, string | undefined>>
  values: Readonly<Record<string, string | boolean | undefined>>
}

/**
 * Whether a person is there to answer: both ends are a terminal, it isn't a CI job, and no flag
 * says to print JSON, only plan the change, or go ahead.
 *
 * @param config - the terminal, environment and flags
 * @returns the terminal to ask on, or `undefined` to go ahead without asking
 */
export function askingTerminal(config: ConfirmConfig): PersonTerminal | undefined {
  const { terminal, env, values } = config
  const skipped = values.json === true || values["dry-run"] === true || values.yes === true
  const inCi = env.CI !== undefined && env.CI !== "" && env.CI !== "false"
  return terminal?.input.isTTY === true && terminal.outputIsTTY && !skipped && !inCi
    ? terminal
    : undefined
}

/**
 * Says what a delete takes with it and has the person type its name.
 *
 * @param terminal - where the person is
 * @param output - writes the question
 * @param deletes - how the command describes what it deletes
 * @param found - the thing, as its `get` tool returned it
 * @throws {CliError} when the name doesn't match, and an `Error` when the person cancels
 */
export async function confirmDelete(
  terminal: PersonTerminal,
  output: (text: string) => void,
  deletes: NonNullable<ToolCommand["deletes"]>,
  found: unknown
): Promise<void> {
  const thing = found as { id: string; name: string | null }
  const name = (thing.name ?? "").trim() === "" ? thing.id : (thing.name ?? "").trim()
  const question = `${deletes.warning(name)}\n${texts["type-its-name"]}`
  const typed = await terminalAsk({ input: terminal.input, output }).line(question, "")
  if (typed.trim() !== name) {
    throw new CliError(texts["name-not-matched"])
  }
}

import { readFileSync } from "node:fs"

import { parse } from "yaml"

import { CliError } from "../envelope.ts"
import { nextSteps, toRun } from "../next.ts"
import { fillText, textsOf } from "../text.ts"
import type { Tool } from "../tools/tool.ts"

const texts = textsOf("messages-commands")

/** A flag a command adds to the common ones; values are parsed as strings or booleans. */
export type OptionSpec = { type: "string" | "boolean" }

/** What a command's argument mapping receives. */
export type ParsedArgs = {
  values: Readonly<Record<string, string | boolean | undefined>>
  positionals: readonly string[]
}

/** A `qualithm <resource> <verb>` (or single-word `qualithm <command>`) command that runs a tool. */
export type ToolCommand = {
  /** The resource and verb, e.g. `["token", "list"]`, or one word, e.g. `["apply"]`. */
  path: readonly [string, string] | readonly [string]
  /** Other names for the verb. */
  aliases?: readonly string[]
  /** The tool it runs. */
  tool: Tool
  /** Flags beyond the common ones. */
  options: Readonly<Record<string, OptionSpec>>
  /** For a delete: what reads the thing first, and what a person is told goes with it. */
  deletes?: { look: Tool; warning: (name: string) => string }
  /** Whether the tool takes a `teamId`: it is filled with the team every other command acts on. */
  inTeam?: boolean
  /**
   * Maps flags and positionals to the tool's input; `dryRun` is added for mutating tools.
   *
   * @throws {CliError} when a required argument is missing or malformed
   */
  toInput: (args: ParsedArgs) => Record<string, unknown>
  /**
   * Renders a successful payload for a person: the answer, then where to open it and what to run
   * next. `app` is the app's origin, or `undefined` for an API that has none.
   */
  human: (data: unknown, input: Record<string, unknown>, app?: string) => string
}

/** A verb the CLI recognises only to say where the action lives instead. */
export type RefusedCommand = {
  path: readonly [string, string]
  aliases?: readonly string[]
  /** Why, and where to go. */
  refuse: string
}

/** One CLI command. */
export type Command = ToolCommand | RefusedCommand

/**
 * Reads an optional integer flag.
 *
 * @param values - the parsed flags
 * @param name - the flag
 * @returns the integer, or `undefined` when the flag is absent
 * @throws {CliError} when the flag isn't a whole number
 */
export function intOption(values: ParsedArgs["values"], name: string): number | undefined {
  const raw = values[name]
  if (raw === undefined) {
    return undefined
  }
  const value = Number(raw)
  if (typeof raw !== "string" || !Number.isInteger(value)) {
    throw new CliError(fillText(texts["whole-number-needed"], { flag: `--${name}` }))
  }
  return value
}

/**
 * Reads an optional string flag.
 *
 * @param values - the parsed flags
 * @param name - the flag
 * @returns the value, or `undefined` when the flag is absent or empty
 */
export function stringOption(values: ParsedArgs["values"], name: string): string | undefined {
  const raw = values[name]
  return typeof raw === "string" && raw !== "" ? raw : undefined
}

/**
 * Reads a required positional argument.
 *
 * @param positionals - the positionals after the verb
 * @param index - which one
 * @param label - what it is, for the error
 * @returns the argument
 * @throws {CliError} when it's missing
 */
export function requirePositional(
  positionals: readonly string[],
  index: number,
  label: string
): string {
  const value = positionals[index]
  if (value === undefined || value === "") {
    throw new CliError(fillText(texts["argument-missing"], { argument: label }))
  }
  return value
}

/**
 * The line under a list naming the command that shows one of its items.
 *
 * @param resource - the resource, whose `get` verb takes an id
 * @param items - the listed items; the first one's id is in the command
 * @returns the line, or nothing for an empty list
 */
export function seeOne(resource: string, items: readonly { id: string }[]): string {
  const [first] = items
  return first === undefined ? "" : nextSteps([texts["see-one"], toRun(resource, "get", first.id)])
}

/**
 * Reads a file a flag names.
 *
 * @param path - the path
 * @param what - what the file holds, for the error
 * @returns the file's text
 * @throws {CliError} with code `error` when the file can't be read
 */
export function readFileArg(path: string, what: string): string {
  try {
    return readFileSync(path, "utf8")
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new CliError(fillText(texts["read-failed"], { what, reason }), "error")
  }
}

/**
 * Reads a JSON or YAML file a flag names. YAML is a superset of JSON, so one parser reads both.
 *
 * @param path - the path
 * @param what - what the file holds, for the error
 * @returns the parsed document, unchecked
 * @throws {CliError} when the file can't be read (`error`) or parsed (`usage`)
 */
export function readDocumentArg(path: string, what: string): unknown {
  const text = readFileArg(path, what)
  try {
    return parse(text) as unknown
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new CliError(fillText(texts["document-invalid"], { path, reason }))
  }
}

/** The paging flags every list takes. */
export const PAGE_OPTIONS = {
  cursor: { type: "string" },
  limit: { type: "string" }
} as const satisfies Record<string, OptionSpec>

/**
 * Reads the paging flags.
 *
 * @param values - the parsed flags
 * @returns the tool input they make
 */
export function pageArgs(values: ParsedArgs["values"]): { cursor?: string; limit?: number } {
  const cursor = stringOption(values, "cursor")
  const limit = intOption(values, "limit")
  return {
    ...(cursor === undefined ? {} : { cursor }),
    ...(limit === undefined ? {} : { limit })
  }
}

/**
 * Reads a required string flag.
 *
 * @param values - the parsed flags
 * @param name - the flag
 * @returns the value
 * @throws {CliError} when it's missing
 */
export function requireOption(values: ParsedArgs["values"], name: string): string {
  const value = stringOption(values, name)
  if (value === undefined) {
    throw new CliError(fillText(texts["argument-missing"], { argument: `--${name}` }))
  }
  return value
}

/**
 * Splits a comma-separated value.
 *
 * @param raw - the value
 * @returns its items, trimmed, without empty ones
 */
export function commaList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "")
}

import { z } from "zod"

import { type CliText, cliText } from "../_hub/cli-text.ts"
import type { Session } from "../platform.ts"
import { fillText, type IsPlain, type TextValues } from "../text.ts"

/** The input every mutating tool takes, so an agent can plan a change before making it. */
export const dryRunInput = {
  dryRun: z.boolean().optional().describe("plan the mutation without applying it")
}

/** The paging input every list tool takes. */
export const pageInput = {
  cursor: z
    .string()
    .min(1)
    .optional()
    .describe("nextCursor from the previous page; omit for the first page"),
  limit: z.number().int().min(1).max(100).optional().describe("items per page, at most 100")
}

/**
 * One platform operation, shared by the MCP tool and the CLI command that expose it, so the two
 * surfaces never diverge.
 */
export type Tool<Shape extends z.ZodRawShape = z.ZodRawShape> = {
  /** The MCP tool name, in `snake_case`. */
  name: string
  /** What the tool does, for the agent choosing it. */
  description: string
  /** Whether it changes state; a mutating tool's input carries `dryRun`. */
  mutating: boolean
  /**
   * The platform `operationId`s it calls, so the route coverage check can find a `management`
   * operation no tool reaches. Empty for a tool that never calls the platform.
   */
  operations: readonly string[]
  /** True for a tool that acts on this computer, such as a plugged-in board, not the platform. */
  local?: boolean
  /** The input fields. */
  input: Shape
  /**
   * Performs the operation.
   *
   * @param session - the platform connection, already in dry-run mode when asked
   * @param input - the validated input
   * @returns the API's payload, or `undefined` for an operation with none
   */
  run: (session: Session, input: z.infer<z.ZodObject<Shape>>) => Promise<unknown>
}

/** The groups of tool descriptions: `tools-devices`, `tools-scopes` and the rest. */
type ToolGroup = Extract<keyof CliText, `tools-${string}`>

/** A tool with a description, so a tool without one fails the build. */
export type ToolName = { [Group in ToolGroup]: keyof CliText[Group]["texts"] }[ToolGroup]

/** The text under a tool's name. */
type Description<Name extends ToolName> = {
  [Group in ToolGroup]: Name extends keyof CliText[Group]["texts"]
    ? Extract<CliText[Group]["texts"][Name], string>
    : never
}[ToolGroup]

/** The values a tool's description needs, and none for one without placeholders. */
type DescriptionValues<Name extends ToolName> =
  IsPlain<Description<Name>> extends true
    ? { describe?: undefined }
    : { describe: TextValues<Description<Name>> }

const DESCRIPTIONS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(cliText).flatMap(([group, { texts }]) =>
    group.startsWith("tools-") ? Object.entries(texts) : []
  )
)

/**
 * Declares a tool, checking its handler against its input, and widens it so every tool fits one
 * list. `callTool` parses input with the tool's own schema before `run` sees it.
 *
 * @param tool - the tool, whose description is the synced text under its name; `describe` holds the
 * values that text needs
 * @returns the tool with its description
 */
export function defineTool<Shape extends z.ZodRawShape, Name extends ToolName>({
  describe,
  ...tool
}: Omit<Tool<Shape>, "description" | "name"> & { name: Name } & DescriptionValues<Name>): Tool {
  const description = fillText(DESCRIPTIONS[tool.name] ?? "", describe ?? {})
  return { ...tool, description } as unknown as Tool
}

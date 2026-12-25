import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"

import { CliError, failure, type Result, success } from "./envelope.ts"
import type { Session } from "./platform.ts"
import { TOOLS } from "./tools/index.ts"
import type { Tool } from "./tools/tool.ts"

/** Builds the platform session one call runs on. */
export type SessionFactory = (dryRun: boolean) => Session

/**
 * A session built on first use, for a local tool: a deploy reaches the platform only to claim a
 * new board, so the others work without a token.
 */
function lazySession(newSession: SessionFactory, dryRun: boolean): Session {
  let session: Session | undefined
  return new Proxy({} as Session, {
    get: (_target, property) => {
      session ??= newSession(dryRun)
      const value: unknown = Reflect.get(session, property, session)
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(session)
        : value
    }
  })
}

/**
 * Runs one tool: validates its input, opens a session (in dry-run mode when asked) unless the
 * tool is local, and returns the envelope. Never throws.
 *
 * @param tool - the tool
 * @param newSession - builds the session
 * @param args - the raw input
 * @returns the envelope
 */
export async function callTool(
  tool: Tool,
  newSession: SessionFactory,
  args: unknown
): Promise<Result> {
  const parsed = z.object(tool.input).safeParse(args ?? {})
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue?.path.join(".") ?? ""
    const detail = (issue?.message ?? "invalid input").toLowerCase()
    return failure(new CliError(field === "" ? detail : `${field}: ${detail}`))
  }
  const input = parsed.data as Record<string, unknown>
  const dryRun = tool.mutating && input.dryRun === true
  try {
    const session = tool.local === true ? lazySession(newSession, dryRun) : newSession(dryRun)
    const data = await tool.run(session, input)
    // A tool that plans several changes reports them as data; mark the envelope a dry run too.
    return dryRun ? { ...success(data), dryRun: true } : success(data)
  } catch (error) {
    return failure(error)
  }
}

/**
 * The MCP result for an envelope: the envelope as structured content and as text, flagged as an
 * error when it failed.
 *
 * @param result - the envelope
 * @returns the tool result
 */
export function toCallToolResult(result: Result): CallToolResult {
  const text = result.ok
    ? JSON.stringify(result)
    : `${result.code ?? "error"}: ${result.message ?? "request failed"}`
  return {
    content: [{ type: "text", text }],
    structuredContent: result,
    ...(result.ok ? {} : { isError: true })
  }
}

/** What `initialize` tells an agent about every tool. */
export const SERVER_INSTRUCTIONS = [
  "Every tool returns one result envelope: {ok, code?, message?, dryRun?, data?}. Branch on ok and code, never on message.",
  "A tool that changes something takes dryRun: pass dryRun: true to see the planned change without making it, then call again without it.",
  "A list whose data has unavailableZones is incomplete: the platform got no answer from those zones, so their items are missing. Say so, and call again to see them.",
  "Read-only tools are annotated readOnlyHint; tools that delete, revoke or overwrite are annotated destructiveHint."
].join(" ")

// Mutations that remove or overwrite something a repeat call can't bring back.
const DESTRUCTIVE = /^(delete|revoke|remove|rotate|flash|share|unshare)_/
// Mutations a repeat call with the same input changes nothing further.
const IDEMPOTENT =
  /^(delete|revoke|remove|update|set|release|close|subscribe|unsubscribe|unshare)_|^(connect|disconnect)_agents$/

/**
 * The MCP annotations for a tool, derived from whether it mutates and from its verb.
 *
 * @param tool - the tool
 * @returns its annotations
 */
export function toolAnnotations(tool: Tool): ToolAnnotations {
  if (!tool.mutating) {
    return { readOnlyHint: true }
  }
  return {
    readOnlyHint: false,
    destructiveHint: DESTRUCTIVE.test(tool.name),
    idempotentHint: IDEMPOTENT.test(tool.name)
  }
}

/**
 * Builds the MCP server with every tool registered.
 *
 * @param newSession - builds the session each call runs on
 * @param version - the server's version
 * @param tools - the tools to serve; defaults to all of them
 * @returns the server, not yet connected
 */
export function buildMcpServer(
  newSession: SessionFactory,
  version: string,
  tools: readonly Tool[] = TOOLS
): McpServer {
  const server = new McpServer(
    { name: "qualithm", title: "Qualithm", version },
    { capabilities: { tools: { listChanged: false } }, instructions: SERVER_INSTRUCTIONS }
  )
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.input,
        annotations: toolAnnotations(tool)
      },
      async (args: unknown) => toCallToolResult(await callTool(tool, newSession, args))
    )
  }
  return server
}

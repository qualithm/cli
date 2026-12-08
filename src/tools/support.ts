import { randomUUID } from "node:crypto"

import { SupportApi } from "@qualithm/platform"
import { z } from "zod"

import type { Session } from "../platform.ts"
import { VERSION } from "../version.ts"
import { defineTool, dryRunInput, pageInput, type Tool } from "./tool.ts"

/** What a ticket is about, as the API names it. */
export const TICKET_CATEGORIES = [
  "account_access",
  "billing",
  "security",
  "data_protection",
  "outage",
  "technical",
  "other"
] as const

/** How bad it is, most severe first. */
export const TICKET_SEVERITIES = ["production_down", "blocked", "degraded", "question"] as const

/** Where a ticket stands. */
export const TICKET_STATUSES = ["open", "pending", "closed"] as const

/** Whether a known problem's fix is deployed. */
export const KNOWN_PROBLEM_STATUSES = ["open", "resolved"] as const

/** The most error codes or request IDs a ticket's diagnostics carry. */
const MAX_DIAGNOSTIC_ITEMS = 20

/** What a ticket's diagnostics hold; the API accepts nothing else. */
export type TicketDiagnostics = {
  errorCodes?: string[]
  requestIds?: string[]
  sdkVersion?: string
  firmwareVersion?: string
}

/** A support ticket as the API serves it. */
export type SupportTicket = {
  id: string
  teamId: string
  subject: string
  status: (typeof TICKET_STATUSES)[number]
  channel: string
  category: (typeof TICKET_CATEGORIES)[number]
  severity: (typeof TICKET_SEVERITIES)[number]
  severityInferred: boolean
  planTier: string
  bestEffort: boolean
  plusOnes: number
  knownProblemId: string | null
  diagnostics: TicketDiagnostics
  dueAt: string | null
  closedAt: string | null
  createdAt: string
  updatedAt: string
}

/** A message on a ticket. */
export type SupportTicketMessage = {
  id: string
  ticketId: string
  authorKind: "customer" | "staff" | "system"
  body: string
  createdAt: string
}

/** A ticket with its messages, oldest first. */
export type SupportTicketThread = { ticket: SupportTicket; messages: SupportTicketMessage[] }

/** A known problem as anyone may read it. */
export type KnownProblem = {
  id: string
  title: string
  summary: string
  workaround: string | null
  status: (typeof KNOWN_PROBLEM_STATUSES)[number]
  errorCodes: string[]
  resolvedAt: string | null
  createdAt: string
  updatedAt: string
}

/** One page of a cursor-paged list. */
export type CursorPage<T> = { items: T[]; nextCursor?: string | null }

/** The support API on the session's client: its base URL, credential, `fetch` and dry-run refusal. */
function support(session: Session): SupportApi {
  return session.client.api(SupportApi)
}

/**
 * The envelope's `data`, read raw so the output is the API's JSON as served: the typed models turn
 * timestamps into `Date`s.
 *
 * @param response - the raw response of a generated call
 * @returns the envelope's `data`
 */
async function data(response: { raw: Response }): Promise<unknown> {
  const body = (await response.raw.json()) as { data?: unknown }
  return body.data
}

/**
 * Where a ticket was filed from, read from the session's User-Agent.
 *
 * @param session - the platform connection
 * @returns `mcp` for the MCP server, `cli` for the CLI, else `api`
 */
export function ticketChannel(session: Session): "mcp" | "cli" | "api" {
  const agent = session.userAgent ?? ""
  return agent.startsWith("qualithm-mcp/") ? "mcp" : agent.startsWith("qualithm/") ? "cli" : "api"
}

function merged(given: readonly string[] | undefined, recent: readonly string[]): string[] {
  return [...new Set([...(given ?? []), ...recent])].slice(0, MAX_DIAGNOSTIC_ITEMS)
}

/**
 * The diagnostics a ticket carries: the codes and request IDs given, then those of the recent
 * failed requests outside support; the SDK version given, else this CLI's; and the firmware
 * version given.
 *
 * @param session - the platform connection, whose failures are read
 * @param given - what the caller passed
 * @param attachRecent - whether to add the recent failed requests
 * @returns the diagnostics, without empty fields, and when the failures were read, or `undefined`
 *   when none were attached
 */
export function ticketDiagnostics(
  session: Session,
  given: TicketDiagnostics,
  attachRecent = true
): { diagnostics: TicketDiagnostics; attachedAt: number | undefined } {
  const recent = attachRecent ? session.failures.recent() : undefined
  const errorCodes = merged(given.errorCodes, recent?.errorCodes ?? [])
  const requestIds = merged(given.requestIds, recent?.requestIds ?? [])
  return {
    diagnostics: {
      ...(errorCodes.length === 0 ? {} : { errorCodes }),
      ...(requestIds.length === 0 ? {} : { requestIds }),
      sdkVersion: given.sdkVersion ?? session.userAgent ?? `qualithm/${VERSION}`,
      ...(given.firmwareVersion === undefined ? {} : { firmwareVersion: given.firmwareVersion })
    },
    attachedAt: recent?.at
  }
}

const diagnosticText = z.string().min(1).max(200)
const diagnosticList = z.array(diagnosticText).max(MAX_DIAGNOSTIC_ITEMS)
const ticketId = z.string().min(1).describe("id of the ticket")
const knownProblemId = z.string().min(1).describe("id of the known problem")
const message = z.string().min(1).max(10_000)

/** Opens a support ticket with diagnostics attached. */
export const openSupportTicket = defineTool({
  name: "open_support_ticket",
  description:
    "Open a support ticket for the team. Check list_known_problems with the error code first: subscribing to a match counts as your +1. The error codes and request IDs of requests that failed in the last 15 minutes, outside support, are attached with this server's version, and each goes on one ticket only. Known error codes set the severity, and a ticket whose error codes match an open ticket joins it as a +1. Pass dryRun to see the ticket and diagnostics without sending them.",
  mutating: true,
  operations: ["openSupportTicket"],
  input: {
    subject: z.string().min(1).max(200).describe("one line on what fails"),
    message: message.describe("what you did, what happened and what you expected"),
    category: z.enum(TICKET_CATEGORIES).optional().describe("what it is about; other when absent"),
    severity: z
      .enum(TICKET_SEVERITIES)
      .optional()
      .describe("how bad it is; question when absent. Known error codes set it instead"),
    errorCodes: diagnosticList
      .optional()
      .describe("API error codes you hit, most recent first, before the recent failures"),
    requestIds: diagnosticList.optional().describe("request IDs of the failed requests"),
    sdkVersion: diagnosticText
      .optional()
      .describe("the SDK and version your code runs; this server's version when absent"),
    firmwareVersion: diagnosticText.optional().describe("the device's firmware version"),
    attachRecent: z
      .boolean()
      .optional()
      .describe(
        "attach the recent failures; true when absent. False for a ticket they have nothing to do with"
      ),
    ...dryRunInput
  },
  run: async (session, input) => {
    const { diagnostics, attachedAt } = ticketDiagnostics(
      session,
      {
        ...(input.errorCodes === undefined ? {} : { errorCodes: input.errorCodes }),
        ...(input.requestIds === undefined ? {} : { requestIds: input.requestIds }),
        ...(input.sdkVersion === undefined ? {} : { sdkVersion: input.sdkVersion }),
        ...(input.firmwareVersion === undefined ? {} : { firmwareVersion: input.firmwareVersion })
      },
      input.attachRecent ?? true
    )
    const opened = await data(
      await support(session).openSupportTicketRaw({
        teamId: await session.teamId(),
        idempotencyKey: randomUUID(),
        openSupportTicketRequest: {
          subject: input.subject,
          message: input.message,
          ...(input.category === undefined ? {} : { category: input.category }),
          ...(input.severity === undefined ? {} : { severity: input.severity }),
          channel: ticketChannel(session),
          diagnostics
        }
      })
    )
    // A failure belongs to one ticket: the next one starts clean.
    if (attachedAt !== undefined) {
      session.failures.clear(attachedAt)
    }
    return opened
  }
})

/** Lists the team's support tickets. */
export const listSupportTickets = defineTool({
  name: "list_support_tickets",
  description: "List the team's support tickets, newest first.",
  mutating: false,
  operations: ["listSupportTickets"],
  input: {
    status: z
      .enum(TICKET_STATUSES)
      .optional()
      .describe("only tickets in this status; pending waits on you"),
    ...pageInput
  },
  run: async (session, input) =>
    data(
      await support(session).listSupportTicketsRaw({
        teamId: await session.teamId(),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        ...(input.limit === undefined ? {} : { limit: input.limit })
      })
    )
})

/** Reads a ticket and its messages. */
export const getSupportTicket = defineTool({
  name: "get_support_ticket",
  description: "Read a support ticket and its messages, oldest first.",
  mutating: false,
  operations: ["getSupportTicket"],
  input: { ticketId },
  run: async (session, input) =>
    data(
      await support(session).getSupportTicketRaw({
        teamId: await session.teamId(),
        ticketId: input.ticketId
      })
    )
})

/** Adds a message to a ticket. */
export const replySupportTicket = defineTool({
  name: "reply_support_ticket",
  description:
    "Add a message to a support ticket. A message on a pending or closed ticket reopens it.",
  mutating: true,
  operations: ["addSupportTicketMessage"],
  input: { ticketId, message: message.describe("the reply"), ...dryRunInput },
  run: async (session, input) =>
    data(
      await support(session).addSupportTicketMessageRaw({
        teamId: await session.teamId(),
        ticketId: input.ticketId,
        idempotencyKey: randomUUID(),
        addSupportTicketMessageRequest: { message: input.message }
      })
    )
})

/** Closes a ticket. */
export const closeSupportTicket = defineTool({
  name: "close_support_ticket",
  description: "Close a support ticket. A new message reopens it.",
  mutating: true,
  operations: ["closeSupportTicket"],
  input: { ticketId, ...dryRunInput },
  run: async (session, input) =>
    data(
      await support(session).closeSupportTicketRaw({
        teamId: await session.teamId(),
        ticketId: input.ticketId
      })
    )
})

/** Looks up known problems, by the error code they explain. */
export const listKnownProblems = defineTool({
  name: "list_known_problems",
  description:
    "List known problems, newest first. Pass the error code you hit before opening a ticket: when an open known problem explains it, use its workaround and subscribe_known_problem instead of opening a ticket.",
  mutating: false,
  operations: ["listKnownProblems"],
  input: {
    errorCode: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/, "error code is lowercase snake_case")
      .optional()
      .describe("only known problems that explain this API error code"),
    status: z
      .enum(KNOWN_PROBLEM_STATUSES)
      .optional()
      .describe("open, or resolved once the fix is deployed"),
    ...pageInput
  },
  run: async (session, input) =>
    data(
      await support(session).listKnownProblemsRaw({
        ...(input.errorCode === undefined ? {} : { errorCode: input.errorCode }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        ...(input.limit === undefined ? {} : { limit: input.limit })
      })
    )
})

/** Subscribes the team to a known problem, as its +1. */
export const subscribeKnownProblem = defineTool({
  name: "subscribe_known_problem",
  description:
    "Subscribe the team to an open known problem. It counts as the team's +1 instead of a ticket, and you get an email when the fix is deployed.",
  mutating: true,
  operations: ["subscribeKnownProblem"],
  input: { knownProblemId, ...dryRunInput },
  run: async (session, input) =>
    data(
      await support(session).subscribeKnownProblemRaw({
        teamId: await session.teamId(),
        knownProblemId: input.knownProblemId
      })
    )
})

/** Unsubscribes the team from a known problem. */
export const unsubscribeKnownProblem = defineTool({
  name: "unsubscribe_known_problem",
  description: "Unsubscribe the team from a known problem.",
  mutating: true,
  operations: ["unsubscribeKnownProblem"],
  input: { knownProblemId, ...dryRunInput },
  run: async (session, input) => {
    await support(session).unsubscribeKnownProblemRaw({
      teamId: await session.teamId(),
      knownProblemId: input.knownProblemId
    })
    return undefined
  }
})

/** Support tools: tickets and known problems. */
export const supportTools: readonly Tool[] = [
  listKnownProblems,
  subscribeKnownProblem,
  unsubscribeKnownProblem,
  openSupportTicket,
  listSupportTickets,
  getSupportTicket,
  replySupportTicket,
  closeSupportTicket
]

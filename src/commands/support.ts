import { CliError } from "../envelope.ts"
import { appLink, nextSteps, toRun } from "../next.ts"
import { dash, table, when } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import {
  closeSupportTicket,
  type CursorPage,
  getSupportTicket,
  type KnownProblem,
  listKnownProblems,
  listSupportTickets,
  openSupportTicket,
  replySupportTicket,
  subscribeKnownProblem,
  type SupportTicket,
  type SupportTicketThread,
  unsubscribeKnownProblem
} from "../tools/support.ts"
import {
  type Command,
  intOption,
  type ParsedArgs,
  requirePositional,
  stringOption
} from "./command.ts"

const texts = textsOf("messages-commands")

const PAGE_OPTIONS = { cursor: { type: "string" }, limit: { type: "string" } } as const

function listOption(values: ParsedArgs["values"], name: string): string[] | undefined {
  const raw = stringOption(values, name)
  const items = raw
    ?.split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "")
  return items === undefined || items.length === 0 ? undefined : items
}

function requireOption(values: ParsedArgs["values"], name: string): string {
  const value = stringOption(values, name)
  if (value === undefined) {
    throw new CliError(fillText(texts["argument-missing"], { argument: `--${name}` }))
  }
  return value
}

function ticketSteps(app: string | undefined, id: string): string {
  return nextSteps(
    [texts["open-it"], appLink(app, "support", id)],
    [texts["reply-to-it"], toRun("support", "reply", id, "--message", '"..."')]
  )
}

function thread(data: unknown, _input: unknown, app?: string): string {
  const { ticket, messages } = data as SupportTicketThread
  const head = [
    fillText(texts["ticket-title"], { id: ticket.id, subject: ticket.subject }),
    fillText(texts["ticket-details"], {
      status: ticket.status,
      severity: ticket.severity,
      category: ticket.category,
      plan: ticket.planTier
    }),
    ...(ticket.knownProblemId === null
      ? []
      : [fillText(texts["ticket-known-problem"], { id: ticket.knownProblemId })])
  ]
  const body = messages.map((m) => `\n${when(m.createdAt)} ${m.authorKind}\n${m.body}\n`)
  return `${head.join("\n")}\n${body.join("")}${ticketSteps(app, ticket.id)}`
}

/** `qualithm support …`: tickets and known problems. */
export const supportCommands: readonly Command[] = [
  {
    path: ["support", "open"],
    aliases: ["new"],
    tool: openSupportTicket,
    options: {
      subject: { type: "string" },
      message: { type: "string" },
      category: { type: "string" },
      severity: { type: "string" },
      "error-code": { type: "string" },
      "request-id": { type: "string" },
      "sdk-version": { type: "string" },
      "firmware-version": { type: "string" },
      "no-recent": { type: "boolean" }
    },
    toInput: ({ values }) => ({
      subject: requireOption(values, "subject"),
      message: requireOption(values, "message"),
      category: stringOption(values, "category"),
      severity: stringOption(values, "severity"),
      errorCodes: listOption(values, "error-code"),
      requestIds: listOption(values, "request-id"),
      sdkVersion: stringOption(values, "sdk-version"),
      firmwareVersion: stringOption(values, "firmware-version"),
      attachRecent: values["no-recent"] !== true
    }),
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const { ticket, joined } = data as { ticket: SupportTicket; joined: boolean }
      const outcome = joined
        ? fillText(texts["ticket-joined"], { id: ticket.id })
        : fillText(texts["ticket-opened"], { id: ticket.id, severity: ticket.severity })
      return `${outcome}\n${ticketSteps(app, ticket.id)}`
    }
  },
  {
    path: ["support", "list"],
    aliases: ["ls"],
    tool: listSupportTickets,
    options: { status: { type: "string" }, ...PAGE_OPTIONS },
    toInput: ({ values }) => ({
      status: stringOption(values, "status"),
      cursor: stringOption(values, "cursor"),
      limit: intOption(values, "limit")
    }),
    human: (data: unknown): string => {
      const page = data as CursorPage<SupportTicket>
      return table([
        ["ID", "STATUS", "SEVERITY", "CATEGORY", "UPDATED", "SUBJECT"],
        ...page.items.map((t) => [
          t.id,
          t.status,
          t.severity,
          t.category,
          when(t.updatedAt),
          t.subject
        ])
      ])
    }
  },
  {
    path: ["support", "show"],
    aliases: ["get"],
    tool: getSupportTicket,
    options: {},
    toInput: ({ positionals }) => ({
      ticketId: requirePositional(positionals, 0, texts["ticket-id"])
    }),
    human: thread
  },
  {
    path: ["support", "reply"],
    tool: replySupportTicket,
    options: { message: { type: "string" } },
    toInput: ({ values, positionals }) => ({
      ticketId: requirePositional(positionals, 0, texts["ticket-id"]),
      message: requireOption(values, "message")
    }),
    human: thread
  },
  {
    path: ["support", "close"],
    tool: closeSupportTicket,
    options: {},
    toInput: ({ positionals }) => ({
      ticketId: requirePositional(positionals, 0, texts["ticket-id"])
    }),
    human: (_data, input) => `${fillText(texts["ticket-closed"], { id: String(input.ticketId) })}\n`
  },
  {
    path: ["support", "known"],
    tool: listKnownProblems,
    options: { status: { type: "string" }, ...PAGE_OPTIONS },
    toInput: ({ values, positionals }) => ({
      errorCode: positionals[0] === "" ? undefined : positionals[0],
      status: stringOption(values, "status"),
      cursor: stringOption(values, "cursor"),
      limit: intOption(values, "limit")
    }),
    human: (data: unknown, input: Record<string, unknown>): string => {
      const page = data as CursorPage<KnownProblem>
      const code = typeof input.errorCode === "string" ? input.errorCode : undefined
      if (page.items.length === 0) {
        return code === undefined
          ? `${texts["no-known-problems"]}\n`
          : `${fillText(texts["no-known-problem-for-code"], { code })}\n`
      }
      const rows = table([
        ["ID", "STATUS", "ERROR CODES", "TITLE"],
        ...page.items.map((k) => [k.id, k.status, dash(k.errorCodes.join(",")), k.title])
      ])
      const open = page.items.filter((k) => k.status === "open")
      const workarounds = open
        .filter((k) => k.workaround !== null)
        .map(
          (k) =>
            `\n${fillText(texts["problem-workaround"], { id: k.id, workaround: String(k.workaround) })}\n`
        )
      const plusOne =
        open.length === 0
          ? ""
          : `\n${fillText(texts["subscribe-instead"], { id: open[0]?.id ?? "" })}\n`
      return rows + workarounds.join("") + plusOne
    }
  },
  {
    path: ["support", "subscribe"],
    tool: subscribeKnownProblem,
    options: {},
    toInput: ({ positionals }) => ({
      knownProblemId: requirePositional(positionals, 0, texts["known-problem-id"])
    }),
    human: (_data, input) => `${fillText(texts.subscribed, { id: String(input.knownProblemId) })}\n`
  },
  {
    path: ["support", "unsubscribe"],
    tool: unsubscribeKnownProblem,
    options: {},
    toInput: ({ positionals }) => ({
      knownProblemId: requirePositional(positionals, 0, texts["known-problem-id"])
    }),
    human: (_data, input) =>
      `${fillText(texts.unsubscribed, { id: String(input.knownProblemId) })}\n`
  }
]

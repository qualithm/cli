import { CliError } from "../envelope.ts"
import { dash, table, when } from "../table.ts"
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
    throw new CliError(`--${name} is required`)
  }
  return value
}

function thread(data: unknown): string {
  const { ticket, messages } = data as SupportTicketThread
  const head = [
    `ticket ${ticket.id}: ${ticket.subject}`,
    `status ${ticket.status}, severity ${ticket.severity}, category ${ticket.category}, plan ${ticket.planTier}`,
    ...(ticket.knownProblemId === null ? [] : [`known problem ${ticket.knownProblemId}`])
  ]
  const body = messages.map((m) => `\n${when(m.createdAt)} ${m.authorKind}\n${m.body}\n`)
  return `${head.join("\n")}\n${body.join("")}`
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
    human: (data: unknown): string => {
      const { ticket, joined } = data as { ticket: SupportTicket; joined: boolean }
      return joined
        ? `ticket ${ticket.id} already reports this failure: your message joined it as a +1\n`
        : `ticket ${ticket.id} opened, severity ${ticket.severity}\n`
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
    toInput: ({ positionals }) => ({ ticketId: requirePositional(positionals, 0, "ticket id") }),
    human: thread
  },
  {
    path: ["support", "reply"],
    tool: replySupportTicket,
    options: { message: { type: "string" } },
    toInput: ({ values, positionals }) => ({
      ticketId: requirePositional(positionals, 0, "ticket id"),
      message: requireOption(values, "message")
    }),
    human: thread
  },
  {
    path: ["support", "close"],
    tool: closeSupportTicket,
    options: {},
    toInput: ({ positionals }) => ({ ticketId: requirePositional(positionals, 0, "ticket id") }),
    human: (_data, input) => `ticket ${String(input.ticketId)} closed\n`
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
          ? "no known problems\n"
          : `no known problem explains ${code}: open a ticket with qualithm support open --error-code ${code}\n`
      }
      const rows = table([
        ["ID", "STATUS", "ERROR CODES", "TITLE"],
        ...page.items.map((k) => [k.id, k.status, dash(k.errorCodes.join(",")), k.title])
      ])
      const open = page.items.filter((k) => k.status === "open")
      const workarounds = open
        .filter((k) => k.workaround !== null)
        .map((k) => `\n${k.id} workaround: ${String(k.workaround)}\n`)
      const plusOne =
        open.length === 0
          ? ""
          : `\nsubscribe instead of opening a ticket; it counts as your +1: qualithm support subscribe ${open[0]?.id ?? ""}\n`
      return rows + workarounds.join("") + plusOne
    }
  },
  {
    path: ["support", "subscribe"],
    tool: subscribeKnownProblem,
    options: {},
    toInput: ({ positionals }) => ({
      knownProblemId: requirePositional(positionals, 0, "known problem id")
    }),
    human: (_data, input) =>
      `subscribed to ${String(input.knownProblemId)}: you get an email when the fix is deployed\n`
  },
  {
    path: ["support", "unsubscribe"],
    tool: unsubscribeKnownProblem,
    options: {},
    toInput: ({ positionals }) => ({
      knownProblemId: requirePositional(positionals, 0, "known problem id")
    }),
    human: (_data, input) => `unsubscribed from ${String(input.knownProblemId)}\n`
  }
]

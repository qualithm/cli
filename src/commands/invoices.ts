import type { InvoiceDocument, InvoicePage } from "@qualithm/platform"

import { nextSteps, toRun } from "../next.ts"
import { table, when } from "../table.ts"
import { textsOf } from "../text.ts"
import { getInvoiceDocument, listInvoices } from "../tools/billing.ts"
import { moneyCell } from "./billing.ts"
import { type Command, PAGE_OPTIONS, pageArgs, requirePositional } from "./command.ts"

const texts = textsOf("messages-commands")

/** `qualithm invoice …`: the team's invoices, and an invoice's document link. */
export const invoiceCommands: readonly Command[] = [
  {
    path: ["invoice", "list"],
    aliases: ["ls"],
    tool: listInvoices,
    options: PAGE_OPTIONS,
    toInput: ({ values }) => pageArgs(values),
    human: (data: unknown): string => {
      const { items } = data as InvoicePage
      const [first] = items
      return (
        table([
          ["ID", "STATUS", "TOTAL", "CREATED"],
          ...items.map((i) => [
            i.id,
            i.status,
            i.total === null ? "-" : moneyCell(i.total),
            when(i.createdAt)
          ])
        ]) +
        nextSteps([
          texts["see-one"],
          first === undefined ? undefined : toRun("invoice", "document", first.id)
        ])
      )
    }
  },
  {
    path: ["invoice", "document"],
    tool: getInvoiceDocument,
    options: {},
    toInput: ({ positionals }) => ({
      invoiceId: requirePositional(positionals, 0, texts["invoice-id"])
    }),
    human: (data: unknown): string => {
      const document = data as InvoiceDocument
      return document.status === "ready" && document.url !== null
        ? `${document.url}\n`
        : `${texts["invoice-generating"]}\n`
    }
  }
]

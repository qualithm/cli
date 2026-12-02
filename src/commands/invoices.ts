import type { InvoiceDocument } from "@qualithm/platform"

import { getInvoiceDocument } from "../tools/billing.ts"
import { type Command, requirePositional } from "./command.ts"

/** `qualithm invoice …`: an invoice's document link. */
export const invoiceCommands: readonly Command[] = [
  {
    path: ["invoice", "document"],
    tool: getInvoiceDocument,
    options: {},
    toInput: ({ positionals }) => ({
      invoiceId: requirePositional(positionals, 0, "invoice id")
    }),
    human: (data: unknown): string => {
      const document = data as InvoiceDocument
      return document.status === "ready" && document.url !== null
        ? `${document.url}\n`
        : "the invoice document is generating: ask again in a few seconds\n"
    }
  }
]

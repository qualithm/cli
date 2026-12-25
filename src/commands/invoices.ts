import type { InvoiceDocument } from "@qualithm/platform"

import { cliText } from "../_hub/cli-text.ts"
import { getInvoiceDocument } from "../tools/billing.ts"
import { type Command, requirePositional } from "./command.ts"

const { texts } = cliText["messages-commands"]

/** `qualithm invoice …`: an invoice's document link. */
export const invoiceCommands: readonly Command[] = [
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

import { BillingApi, PreviewTierChangeRequestTierEnum } from "@qualithm/platform"
import { z } from "zod"

import { textsOf } from "../text.ts"
import { defineTool, pageInput, type Tool } from "./tool.ts"

const inputs = textsOf("messages-tool-inputs")

const tiers = Object.values(PreviewTierChangeRequestTierEnum) as [
  PreviewTierChangeRequestTierEnum,
  ...PreviewTierChangeRequestTierEnum[]
]

/** Reads the team's billing state for the current month. */
export const getBillingSummary = defineTool({
  name: "get_billing_summary",
  mutating: false,
  operations: ["getBillingSummary"],
  input: {},
  run: async (session) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(BillingApi).getBillingSummary({ teamId })
    return data
  }
})

/** Lists the team's invoices. */
export const listInvoices = defineTool({
  name: "list_invoices",
  mutating: false,
  operations: ["listInvoices"],
  input: { ...pageInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(BillingApi).listInvoices({ teamId, ...input })
    return data
  }
})

/**
 * Gets the link to an invoice's document. Read-only despite the POST: the platform builds the
 * document on the first request and returns the same link after.
 */
export const getInvoiceDocument = defineTool({
  name: "get_invoice_document",
  mutating: false,
  operations: ["createInvoiceDocument"],
  input: {
    invoiceId: z.string().min(1).describe(inputs["get-invoice-document-invoice-id"])
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(BillingApi)
      .createInvoiceDocument({ teamId, invoiceId: input.invoiceId })
    return data
  }
})

/**
 * Prices a tier change without applying it. Read-only despite the POST, so it takes no `dryRun`:
 * money-moving billing operations stay human-only.
 */
export const previewTierChange = defineTool({
  name: "preview_tier_change",
  mutating: false,
  operations: ["previewTierChange"],
  input: { tier: z.enum(tiers).describe(inputs["preview-tier-change-tier"]) },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(BillingApi)
      .previewTierChange({ teamId, previewTierChangeRequest: { tier: input.tier } })
    return data
  }
})

/** Billing tools. */
export const billingTools: readonly Tool[] = [
  getBillingSummary,
  listInvoices,
  getInvoiceDocument,
  previewTierChange
]

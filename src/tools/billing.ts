import { BillingApi, PreviewTierChangeRequestTierEnum } from "@qualithm/platform"
import { z } from "zod"

import { defineTool, pageInput, type Tool } from "./tool.ts"

const tiers = Object.values(PreviewTierChangeRequestTierEnum) as [
  PreviewTierChangeRequestTierEnum,
  ...PreviewTierChangeRequestTierEnum[]
]

/** Reads the team's billing state for the current month. */
export const getBillingSummary = defineTool({
  name: "get_billing_summary",
  description:
    "Read the team's billing state for the current month: tier, limits, usage per dimension, and add-ons.",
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
  description: "List the team's invoices.",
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
  description:
    "Get the link to an invoice's document (its PDF). status is ready with the url, or generating while it is built on first request: call again in a few seconds. Read-only.",
  mutating: false,
  operations: ["createInvoiceDocument"],
  input: {
    invoiceId: z.string().min(1).describe("id of the invoice, from list_invoices")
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
  description: "Price a move to a paid tier without applying it. Read-only.",
  mutating: false,
  operations: ["previewTierChange"],
  input: { tier: z.enum(tiers).describe("target paid tier to price") },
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

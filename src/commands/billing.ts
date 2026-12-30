import type { BillingSummary, Money, TierChangePreview } from "@qualithm/platform"

import { nextSteps, toRun } from "../next.ts"
import { dash, table, when } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import { getBillingSummary, previewTierChange } from "../tools/billing.ts"
import { type Command, requirePositional } from "./command.ts"

const texts = textsOf("messages-commands")

/**
 * An amount as a person reads it, such as `USD 12.50`.
 *
 * @param money - the amount in its currency's minor units
 * @returns the amount in the currency's own units, led by its code
 */
export function moneyCell(money: Money): string {
  const { maximumFractionDigits: digits = 2 } = new Intl.NumberFormat("en", {
    style: "currency",
    currency: money.currency
  }).resolvedOptions()
  return `${money.currency} ${(money.amount / 10 ** digits).toFixed(digits)}`
}

/** `qualithm billing …`: the plan's cost this month, and what a change of plan would cost. */
export const billingCommands: readonly Command[] = [
  {
    path: ["billing", "get"],
    aliases: ["show"],
    tool: getBillingSummary,
    options: {},
    toInput: () => ({}),
    human: (data: unknown): string => {
      const billing = data as BillingSummary
      const cheaper = billing.cheaperPlan
      return (
        table([
          ["plan", billing.tier],
          ["month", billing.month],
          ["total", moneyCell(billing.monthlyTotal)],
          ["trialEndsAt", when(billing.trial?.endsAt)],
          ["cancelsAt", when(billing.cancellation?.endsAt)],
          ["cheaperPlan", cheaper === null ? "-" : `${cheaper.plan} (${moneyCell(cheaper.cost)})`]
        ]) +
        nextSteps(
          [texts["see-usage"], toRun("usage", "get")],
          [texts["see-invoices"], toRun("invoice", "list")]
        )
      )
    }
  },
  {
    path: ["billing", "preview"],
    tool: previewTierChange,
    options: {},
    toInput: ({ positionals }) => ({ tier: requirePositional(positionals, 0, texts.plan) }),
    human: (data: unknown): string => {
      const preview = data as TierChangePreview
      const { amount } = preview.amountDue
      const text =
        amount === 0
          ? texts["plan-change-free"]
          : amount < 0
            ? texts["plan-change-credit"]
            : texts["plan-change-cost"]
      const due = moneyCell({ ...preview.amountDue, amount: Math.abs(amount) })
      return `${fillText(text, { from: dash(preview.from), to: preview.to, amount: due })}\n`
    }
  }
]

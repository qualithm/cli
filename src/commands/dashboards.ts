import type { CreatedDashboardShare, DashboardPage, DashboardShare } from "@qualithm/platform"

import { cliText } from "../_hub/cli-text.ts"
import { CliError } from "../envelope.ts"
import { dash, table, when } from "../table.ts"
import { fillText } from "../text.ts"
import {
  listDashboards,
  setDashboardEmbedSites,
  shareDashboard,
  unshareDashboard
} from "../tools/dashboards.ts"
import {
  type Command,
  intOption,
  type ParsedArgs,
  requirePositional,
  stringOption
} from "./command.ts"

const { texts } = cliText["messages-commands"]

function sitesInput({ values, positionals }: ParsedArgs): Record<string, unknown> {
  const dashboardId = requirePositional(positionals, 0, texts["dashboard-id"])
  const sites = (stringOption(values, "site") ?? "")
    .split(",")
    .map((site) => site.trim())
    .filter((site) => site !== "")
  if (values.clear === true && sites.length > 0) {
    throw new CliError(fillText(texts["flags-conflict"], { first: "--site", second: "--clear" }))
  }
  if (values.clear !== true && sites.length === 0) {
    throw new CliError(texts["site-missing"])
  }
  return { dashboardId, sites }
}

/** `qualithm dashboard …`: list dashboards, share one, and choose the sites that may embed it. */
export const dashboardCommands: readonly Command[] = [
  {
    path: ["dashboard", "list"],
    aliases: ["ls"],
    tool: listDashboards,
    options: { cursor: { type: "string" }, limit: { type: "string" } },
    toInput: ({ values }) => ({
      cursor: stringOption(values, "cursor"),
      limit: intOption(values, "limit")
    }),
    human: (data: unknown): string => {
      const page = data as DashboardPage
      return table([
        ["ID", "NAME", "SCOPE", "UPDATED"],
        ...page.items.map((d) => [d.id, d.name, dash(d.scopeName), when(d.updatedAt)])
      ])
    }
  },
  {
    path: ["dashboard", "share"],
    tool: shareDashboard,
    options: {},
    toInput: ({ positionals }) => ({
      dashboardId: requirePositional(positionals, 0, texts["dashboard-id"])
    }),
    human: (data: unknown): string => {
      const share = data as CreatedDashboardShare & { url?: string; embedCode?: string }
      return `${fillText(texts["share-created"], { id: share.dashboardId })}\n${
        share.url === undefined || share.embedCode === undefined
          ? `${fillText(texts["share-token"], { token: share.token })}\n`
          : `${fillText(texts["share-link"], { url: share.url })}\n` +
            `${fillText(texts["share-embed-code"], { code: share.embedCode })}\n` +
            `${fillText(texts["share-how-to-embed"], { id: share.dashboardId })}\n`
      }`
    }
  },
  {
    path: ["dashboard", "embed"],
    tool: setDashboardEmbedSites,
    options: { site: { type: "string" }, clear: { type: "boolean" } },
    toInput: sitesInput,
    human: (data: unknown): string => {
      const { dashboardId, embedOrigins } = data as DashboardShare
      return embedOrigins.length === 0
        ? `${fillText(texts["embedding-ended"], { id: dashboardId })}\n`
        : `${fillText(texts["embedding-allowed"], { id: dashboardId, sites: embedOrigins.join(", ") })}\n`
    }
  },
  {
    path: ["dashboard", "unshare"],
    tool: unshareDashboard,
    options: {},
    toInput: ({ positionals }) => ({
      dashboardId: requirePositional(positionals, 0, texts["dashboard-id"])
    }),
    human: (_data, input) =>
      `${fillText(texts["share-revoked"], { id: String(input.dashboardId) })}\n`
  }
]

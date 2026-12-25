import type { CreatedDashboardShare, DashboardPage, DashboardShare } from "@qualithm/platform"

import { CliError } from "../envelope.ts"
import { dash, table, when } from "../table.ts"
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

function sitesInput({ values, positionals }: ParsedArgs): Record<string, unknown> {
  const dashboardId = requirePositional(positionals, 0, "dashboard id")
  const sites = (stringOption(values, "site") ?? "")
    .split(",")
    .map((site) => site.trim())
    .filter((site) => site !== "")
  if (values.clear === true && sites.length > 0) {
    throw new CliError("--site and --clear can't be used together")
  }
  if (values.clear !== true && sites.length === 0) {
    throw new CliError("--site is required: name every site to allow, or use --clear to allow none")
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
      dashboardId: requirePositional(positionals, 0, "dashboard id")
    }),
    human: (data: unknown): string => {
      const share = data as CreatedDashboardShare & { url?: string; embedCode?: string }
      return `share link created for dashboard ${share.dashboardId}\n${
        share.url === undefined || share.embedCode === undefined
          ? `token (shown once): ${share.token}\n`
          : `link (shown once): ${share.url}\n` +
            `embed code (shown once): ${share.embedCode}\n` +
            `to embed it: qualithm dashboard embed ${share.dashboardId} --site https://www.example.com\n`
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
        ? `no site can embed dashboard ${dashboardId}; its share link still works\n`
        : `dashboard ${dashboardId} can be embedded on ${embedOrigins.join(", ")}\n`
    }
  },
  {
    path: ["dashboard", "unshare"],
    tool: unshareDashboard,
    options: {},
    toInput: ({ positionals }) => ({
      dashboardId: requirePositional(positionals, 0, "dashboard id")
    }),
    human: (_data, input) =>
      `share link of dashboard ${String(input.dashboardId)} revoked, and every embed with it\n`
  }
]

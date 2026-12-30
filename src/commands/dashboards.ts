import type {
  CreatedDashboardShare,
  Dashboard,
  DashboardPage,
  DashboardShare
} from "@qualithm/platform"

import { CliError } from "../envelope.ts"
import { appLink, nextSteps, toRun } from "../next.ts"
import { dash, table, when } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import {
  createDashboard,
  deleteDashboard,
  getDashboard,
  getDashboardShare,
  listDashboards,
  setDashboardEmbedSites,
  shareDashboard,
  unshareDashboard,
  updateDashboard
} from "../tools/dashboards.ts"
import {
  commaList,
  type Command,
  PAGE_OPTIONS,
  pageArgs,
  type ParsedArgs,
  readDocumentArg,
  requireOption,
  requirePositional,
  seeOne,
  stringOption
} from "./command.ts"

const texts = textsOf("messages-commands")

function sitesInput({ values, positionals }: ParsedArgs): Record<string, unknown> {
  const dashboardId = requirePositional(positionals, 0, texts["dashboard-id"])
  const sites = commaList(stringOption(values, "site") ?? "")
  if (values.clear === true && sites.length > 0) {
    throw new CliError(fillText(texts["flags-conflict"], { first: "--site", second: "--clear" }))
  }
  if (values.clear !== true && sites.length === 0) {
    throw new CliError(texts["site-missing"])
  }
  return { dashboardId, sites }
}

const dashboardLink = (app: string | undefined, id: string): string | undefined =>
  appLink(app, "dashboards", id)

const dashboardInput = ({ positionals }: ParsedArgs): { dashboardId: string } => ({
  dashboardId: requirePositional(positionals, 0, texts["dashboard-id"])
})

/** The widgets `--file` holds, if it's given. */
function widgetsOption(values: ParsedArgs["values"]): unknown {
  const path = stringOption(values, "file")
  if (path === undefined) {
    return undefined
  }
  const widgets = readDocumentArg(path, "dashboard")
  if (!Array.isArray(widgets)) {
    throw new CliError(fillText(texts["dashboard-file-shape"], { path }))
  }
  return widgets
}

const DEFINITION_OPTIONS = {
  name: { type: "string" },
  scope: { type: "string" },
  file: { type: "string" }
} as const

/** `qualithm dashboard …`: list, show, create, change and delete dashboards, share one, and choose the sites that may embed it. */
export const dashboardCommands: readonly Command[] = [
  {
    path: ["dashboard", "list"],
    aliases: ["ls"],
    tool: listDashboards,
    options: PAGE_OPTIONS,
    toInput: ({ values }) => pageArgs(values),
    human: (data: unknown): string => {
      const page = data as DashboardPage
      return (
        table([
          ["ID", "NAME", "SCOPE", "UPDATED"],
          ...page.items.map((d) => [d.id, d.name, dash(d.scopeName), when(d.updatedAt)])
        ]) + seeOne("dashboard", page.items)
      )
    }
  },
  {
    path: ["dashboard", "get"],
    aliases: ["show"],
    tool: getDashboard,
    options: {},
    toInput: dashboardInput,
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const dashboard = data as Dashboard
      const widgets = dashboard.payload
      return (
        table([
          ["id", dashboard.id],
          ["name", dashboard.name],
          ["scope", dash(dashboard.scopeName)],
          ["updatedAt", when(dashboard.updatedAt)]
        ]) +
        (widgets.length === 0
          ? ""
          : `\n${table([["WIDGET", "TYPE", "TITLE"], ...widgets.map((w) => [w.id, w.type, dash(w.title)])])}`) +
        nextSteps(
          [texts["open-it"], dashboardLink(app, dashboard.id)],
          [texts["see-sharing"], toRun("dashboard", "sharing", dashboard.id)]
        )
      )
    }
  },
  {
    path: ["dashboard", "create"],
    aliases: ["new"],
    tool: createDashboard,
    options: DEFINITION_OPTIONS,
    toInput: ({ values }) => ({
      name: requireOption(values, "name"),
      scopeId: stringOption(values, "scope"),
      payload: widgetsOption(values)
    }),
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const { id, name } = data as Dashboard
      return `${fillText(texts["dashboard-created"], { id, name })}\n${nextSteps(
        [texts["open-it"], dashboardLink(app, id)],
        [texts["share-it"], toRun("dashboard", "share", id)]
      )}`
    }
  },
  {
    path: ["dashboard", "update"],
    aliases: ["patch"],
    tool: updateDashboard,
    options: DEFINITION_OPTIONS,
    toInput: (args: ParsedArgs): Record<string, unknown> => {
      const change = {
        name: stringOption(args.values, "name"),
        scopeId: stringOption(args.values, "scope"),
        payload: widgetsOption(args.values)
      }
      if (Object.values(change).every((value) => value === undefined)) {
        throw new CliError(texts["dashboard-change-missing"])
      }
      return { ...dashboardInput(args), ...change }
    },
    human: (_data: unknown, input: Record<string, unknown>, app?: string): string => {
      const id = String(input.dashboardId)
      return `${fillText(texts["dashboard-updated"], { id })}\n${nextSteps(
        [texts["open-it"], dashboardLink(app, id)],
        [texts["see-it"], toRun("dashboard", "get", id)]
      )}`
    }
  },
  {
    path: ["dashboard", "delete"],
    aliases: ["rm"],
    tool: deleteDashboard,
    deletes: {
      look: getDashboard,
      warning: (name) => fillText(texts["delete-dashboard"], { name })
    },
    options: {},
    toInput: dashboardInput,
    human: (_data, input) =>
      `${fillText(texts["dashboard-deleted"], { id: String(input.dashboardId) })}\n`
  },
  {
    path: ["dashboard", "sharing"],
    tool: getDashboardShare,
    options: {},
    toInput: dashboardInput,
    human: (data: unknown): string => {
      const { dashboardId: id, createdAt, embedOrigins } = data as DashboardShare
      return `${fillText(texts["share-since"], { id, time: when(createdAt) })}\n${
        embedOrigins.length === 0
          ? texts["embedded-nowhere"]
          : fillText(texts["embedding-allowed"], { id, sites: embedOrigins.join(", ") })
      }\n${nextSteps([texts["end-it"], toRun("dashboard", "unshare", id)])}`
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

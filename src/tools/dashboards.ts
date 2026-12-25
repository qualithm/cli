import { DashboardsApi, GetSharedDashboardTelemetryWindowEnum } from "@qualithm/platform"
import { z } from "zod"

import { dashboardWidgets } from "./definition.ts"
import { DEFAULT_STREAM_TIMEOUT_MS, readEvents } from "./observability.ts"
import { defineTool, dryRunInput, pageInput, type Tool } from "./tool.ts"

const dashboardId = (what: string): z.ZodString =>
  z.string().min(1).describe(`id of the dashboard ${what}`)

// The SDK's models check each widget's fields; the platform validates their values.
const widgets = (
  description: string
): z.ZodOptional<z.ZodArray<z.ZodRecord<z.ZodString, z.ZodUnknown>>> =>
  z.array(z.record(z.string(), z.unknown())).optional().describe(description)

/** Lists the team's dashboards. */
export const listDashboards = defineTool({
  name: "list_dashboards",
  description: "List dashboards for the token's team.",
  mutating: false,
  operations: ["listDashboards"],
  input: { ...pageInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(DashboardsApi).listDashboards({
      teamId,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.limit === undefined ? {} : { limit: input.limit })
    })
    return data
  }
})

/** Creates a dashboard, team-wide or bound to one scope. */
export const createDashboard = defineTool({
  name: "create_dashboard",
  description: "Create a dashboard, team-wide or bound to one scope.",
  mutating: true,
  operations: ["createDashboard"],
  input: {
    name: z.string().min(1).describe("dashboard name"),
    scopeId: z
      .string()
      .min(1)
      .optional()
      .describe("id of the scope to bind the dashboard to; omit for team-wide"),
    payload: widgets("ordered widget array; omit for an empty dashboard"),
    ...dryRunInput
  },
  run: async (session, input) => {
    const payload = input.payload === undefined ? undefined : dashboardWidgets(input.payload)
    const teamId = await session.teamId()
    const { data } = await session.client.api(DashboardsApi).createDashboard({
      teamId,
      createDashboardRequest: {
        name: input.name,
        ...(input.scopeId === undefined ? {} : { scopeId: input.scopeId }),
        ...(payload === undefined ? {} : { payload })
      }
    })
    return data
  }
})

/** Fetches one dashboard with its widgets. */
export const getDashboard = defineTool({
  name: "get_dashboard",
  description: "Fetch a single dashboard by id, including its widgets.",
  mutating: false,
  operations: ["getDashboard"],
  input: { dashboardId: dashboardId("to fetch") },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(DashboardsApi)
      .getDashboard({ teamId, dashboardId: input.dashboardId })
    return data
  }
})

/** Updates a dashboard's name, scope or widgets; unset fields stay unchanged. */
export const updateDashboard = defineTool({
  name: "update_dashboard",
  description: "Update a dashboard's name, scope, or widget layout.",
  mutating: true,
  operations: ["updateDashboard"],
  input: {
    dashboardId: dashboardId("to update"),
    name: z.string().min(1).optional().describe("new dashboard name"),
    scopeId: z.string().min(1).optional().describe("new scope id to bind the dashboard to"),
    payload: widgets("new ordered widget array"),
    ...dryRunInput
  },
  run: async (session, input) => {
    const payload = input.payload === undefined ? undefined : dashboardWidgets(input.payload)
    const teamId = await session.teamId()
    const { data } = await session.client.api(DashboardsApi).updateDashboard({
      teamId,
      dashboardId: input.dashboardId,
      updateDashboardRequest: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.scopeId === undefined ? {} : { scopeId: input.scopeId }),
        ...(payload === undefined ? {} : { payload })
      }
    })
    return data
  }
})

/** Deletes one dashboard. */
export const deleteDashboard = defineTool({
  name: "delete_dashboard",
  description: "Delete a dashboard by id.",
  mutating: true,
  operations: ["deleteDashboard"],
  input: { dashboardId: dashboardId("to delete"), ...dryRunInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client
      .api(DashboardsApi)
      .deleteDashboard({ teamId, dashboardId: input.dashboardId })
    return undefined
  }
})

/**
 * The app that serves an API's share links: `app.<domain>` for an API at `api.<domain>`.
 *
 * @param baseUrl - the API's base URL
 * @returns the app's origin, or `undefined` for an API at any other address
 */
function appOrigin(baseUrl: string): string | undefined {
  const url = new URL(baseUrl)
  return url.hostname.startsWith("api.")
    ? `${url.protocol}//app.${url.host.slice("api.".length)}`
    : undefined
}

/** Creates a dashboard's share link; the token, link and embed code are returned this once. */
export const shareDashboard = defineTool({
  name: "share_dashboard",
  description:
    "Create a share link for a dashboard, replacing any live one. Returns its token, link and embed code once; they can't be read again. The embed code works on the sites set_dashboard_embed_sites lists.",
  mutating: true,
  operations: ["createDashboardShare"],
  input: { dashboardId: dashboardId("to share"), ...dryRunInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(DashboardsApi)
      .createDashboardShare({ teamId, dashboardId: input.dashboardId })
    const app = appOrigin(session.baseUrl)
    if (app === undefined) {
      return data
    }
    // The token rides in the fragment, which a browser never sends.
    const token = encodeURIComponent(data.token)
    const src = `${app}/embed/${encodeURIComponent(data.id)}#${token}`
    return {
      ...data,
      url: `${app}/shared#${token}`,
      embedCode: `<iframe src="${src}" title="Dashboard" width="100%" height="600" style="border: 0"></iframe>`
    }
  }
})

/** Sets the sites that may embed a dashboard's share link. */
export const setDashboardEmbedSites = defineTool({
  name: "set_dashboard_embed_sites",
  description:
    "Set the sites that may embed a shared dashboard. Replaces the whole list; an empty list ends embedding, and the share link keeps working.",
  mutating: true,
  operations: ["updateDashboardShare"],
  input: {
    dashboardId: dashboardId("whose share link to change"),
    sites: z
      .array(z.string().min(1))
      .describe(
        "each site's exact address, such as https://www.example.com, with no path or wildcard; http only for localhost"
      ),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client.api(DashboardsApi).updateDashboardShare({
      teamId,
      dashboardId: input.dashboardId,
      updateDashboardShareRequest: { embedOrigins: input.sites }
    })
    return data
  }
})

/** Reads whether a dashboard has a share link, without its token. */
export const getDashboardShare = defineTool({
  name: "get_dashboard_share",
  description:
    "Read a dashboard's share link, if it has one, and the sites that may embed it. The token is never returned.",
  mutating: false,
  operations: ["getDashboardShare"],
  input: { dashboardId: dashboardId("whose share link to read") },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const { data } = await session.client
      .api(DashboardsApi)
      .getDashboardShare({ teamId, dashboardId: input.dashboardId })
    return data
  }
})

/** Revokes a dashboard's share link. */
export const unshareDashboard = defineTool({
  name: "unshare_dashboard",
  description: "Revoke a dashboard's share link, so its token stops working.",
  mutating: true,
  operations: ["deleteDashboardShare"],
  input: { dashboardId: dashboardId("to stop sharing"), ...dryRunInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client
      .api(DashboardsApi)
      .deleteDashboardShare({ teamId, dashboardId: input.dashboardId })
    return undefined
  }
})

const shareToken = {
  token: z.string().min(1).describe("the share link's token, as share_dashboard returned it")
}

/**
 * Sends a share link's token as the request's authorization, in a header and never in the URL.
 *
 * @param token - the share link's token
 * @param accept - the Accept header, when the response isn't JSON
 * @returns the SDK's per-request override
 */
function asShare(
  token: string,
  accept?: string
): (context: { init: RequestInit }) => Promise<RequestInit> {
  return async ({ init }) => {
    await Promise.resolve()
    return {
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Share ${token}`,
        ...(accept === undefined ? {} : { Accept: accept })
      }
    }
  }
}

/** Reads the dashboard a share link shows. */
export const getSharedDashboard = defineTool({
  name: "get_shared_dashboard",
  description: "Read the dashboard a share link shows: its name and widgets.",
  mutating: false,
  operations: ["getSharedDashboard"],
  input: { ...shareToken },
  run: async (session, input) => {
    const { data } = await session.client
      .api(DashboardsApi)
      .getSharedDashboard(asShare(input.token))
    return data
  }
})

/** Reads the latest values of the devices a shared dashboard names. */
export const getSharedDashboardValues = defineTool({
  name: "get_shared_dashboard_values",
  description: "Read the latest values of the devices a shared dashboard shows.",
  mutating: false,
  operations: ["getSharedDashboardValues"],
  input: { ...shareToken },
  run: async (session, input) => {
    const { data } = await session.client
      .api(DashboardsApi)
      .getSharedDashboardValues(asShare(input.token))
    return data
  }
})

/** Reads one device metric's history on a shared dashboard. */
export const getSharedDashboardTelemetry = defineTool({
  name: "get_shared_dashboard_telemetry",
  description: "Read the history of one metric from a device a shared dashboard shows.",
  mutating: false,
  operations: ["getSharedDashboardTelemetry"],
  input: {
    ...shareToken,
    deviceId: z.string().min(1).describe("a device the dashboard shows"),
    metric: z.string().min(1).describe("a metric the dashboard reads from that device"),
    window: z
      .enum(Object.values(GetSharedDashboardTelemetryWindowEnum) as [string, ...string[]])
      .describe("how far back to read: 1h, 24h, 7d or 30d")
  },
  run: async (session, input) => {
    const { data } = await session.client.api(DashboardsApi).getSharedDashboardTelemetry(
      {
        deviceId: input.deviceId,
        metric: input.metric,
        window: input.window as GetSharedDashboardTelemetryWindowEnum
      },
      asShare(input.token)
    )
    return data
  }
})

/** Reads the automations a shared dashboard names, with their latest runs. */
export const getSharedDashboardAutomations = defineTool({
  name: "get_shared_dashboard_automations",
  description: "Read the automations a shared dashboard shows, with each one's latest run.",
  mutating: false,
  operations: ["getSharedDashboardAutomations"],
  input: { ...shareToken },
  run: async (session, input) => {
    const { data } = await session.client
      .api(DashboardsApi)
      .getSharedDashboardAutomations(asShare(input.token))
    return data
  }
})

/** Reads a bounded batch from a shared dashboard's live event stream. */
export const streamSharedDashboardEvents = defineTool({
  name: "stream_shared_dashboard_events",
  description:
    "Read a bounded batch from a shared dashboard's live event stream; returns after limit events or the timeout.",
  mutating: false,
  operations: ["streamSharedDashboardEvents"],
  input: {
    ...shareToken,
    limit: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("maximum number of events to read; 0 reads a single event"),
    timeoutMs: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("give up after this many milliseconds; 0 uses a 5s default")
  },
  run: async (session, input) => {
    const limit = input.limit === undefined || input.limit === 0 ? 1 : input.limit
    const timeoutMs =
      input.timeoutMs === undefined || input.timeoutMs === 0
        ? DEFAULT_STREAM_TIMEOUT_MS
        : input.timeoutMs
    // A plain timer, as stream_events uses, so the read always ends.
    const done = new AbortController()
    const timer = setTimeout(() => {
      done.abort()
    }, timeoutMs)
    const share = asShare(input.token, "text/event-stream")
    try {
      const { raw } = await session.client
        .api(DashboardsApi)
        .streamSharedDashboardEventsRaw(async (context) => ({
          ...(await share(context)),
          signal: done.signal
        }))
      return raw.body === null ? [] : await readEvents(raw.body, limit)
    } finally {
      clearTimeout(timer)
      done.abort()
    }
  }
})

/** Dashboard tools. */
export const dashboardTools: readonly Tool[] = [
  listDashboards,
  createDashboard,
  getDashboard,
  updateDashboard,
  deleteDashboard,
  shareDashboard,
  getDashboardShare,
  setDashboardEmbedSites,
  unshareDashboard,
  getSharedDashboard,
  getSharedDashboardValues,
  getSharedDashboardTelemetry,
  getSharedDashboardAutomations,
  streamSharedDashboardEvents
]

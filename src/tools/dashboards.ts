import { DashboardsApi, GetSharedDashboardTelemetryWindowEnum } from "@qualithm/platform"
import { z } from "zod"

import { textsOf } from "../text.ts"
import { dashboardWidgets } from "./definition.ts"
import { DEFAULT_STREAM_TIMEOUT_MS, readEvents } from "./observability.ts"
import { defineTool, dryRunInput, pageInput, type Tool } from "./tool.ts"

const inputs = textsOf("messages-tool-inputs")

const dashboardId = (description: string): z.ZodString => z.string().min(1).describe(description)

// The SDK's models check each widget's fields; the platform validates their values.
const widgets = (
  description: string
): z.ZodOptional<z.ZodArray<z.ZodRecord<z.ZodString, z.ZodUnknown>>> =>
  z.array(z.record(z.string(), z.unknown())).optional().describe(description)

/** Lists the team's dashboards. */
export const listDashboards = defineTool({
  name: "list_dashboards",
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
  mutating: true,
  operations: ["createDashboard"],
  input: {
    name: z.string().min(1).describe(inputs["create-dashboard-name"]),
    scopeId: z.string().min(1).optional().describe(inputs["create-dashboard-scope-id"]),
    payload: widgets(inputs["create-dashboard-payload"]),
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
  mutating: false,
  operations: ["getDashboard"],
  input: { dashboardId: dashboardId(inputs["get-dashboard-dashboard-id"]) },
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
  mutating: true,
  operations: ["updateDashboard"],
  input: {
    dashboardId: dashboardId(inputs["update-dashboard-dashboard-id"]),
    name: z.string().min(1).optional().describe(inputs["update-dashboard-name"]),
    scopeId: z.string().min(1).optional().describe(inputs["update-dashboard-scope-id"]),
    payload: widgets(inputs["update-dashboard-payload"]),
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
  mutating: true,
  operations: ["deleteDashboard"],
  input: { dashboardId: dashboardId(inputs["delete-dashboard-dashboard-id"]), ...dryRunInput },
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
  mutating: true,
  operations: ["createDashboardShare"],
  input: { dashboardId: dashboardId(inputs["share-dashboard-dashboard-id"]), ...dryRunInput },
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
  mutating: true,
  operations: ["updateDashboardShare"],
  input: {
    dashboardId: dashboardId(inputs["set-dashboard-embed-sites-dashboard-id"]),
    sites: z.array(z.string().min(1)).describe(inputs["set-dashboard-embed-sites-sites"]),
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
  mutating: false,
  operations: ["getDashboardShare"],
  input: { dashboardId: dashboardId(inputs["get-dashboard-share-dashboard-id"]) },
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
  mutating: true,
  operations: ["deleteDashboardShare"],
  input: { dashboardId: dashboardId(inputs["unshare-dashboard-dashboard-id"]), ...dryRunInput },
  run: async (session, input) => {
    const teamId = await session.teamId()
    await session.client
      .api(DashboardsApi)
      .deleteDashboardShare({ teamId, dashboardId: input.dashboardId })
    return undefined
  }
})

const shareToken = {
  token: z.string().min(1).describe(inputs["share-token-token"])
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
  mutating: false,
  operations: ["getSharedDashboardTelemetry"],
  input: {
    ...shareToken,
    deviceId: z.string().min(1).describe(inputs["get-shared-dashboard-telemetry-device-id"]),
    metric: z.string().min(1).describe(inputs["get-shared-dashboard-telemetry-metric"]),
    window: z
      .enum(Object.values(GetSharedDashboardTelemetryWindowEnum) as [string, ...string[]])
      .describe(inputs["get-shared-dashboard-telemetry-window"])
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
  mutating: false,
  operations: ["streamSharedDashboardEvents"],
  input: {
    ...shareToken,
    limit: z.number().int().min(0).optional().describe(inputs["stream-events-limit"]),
    timeoutMs: z.number().int().min(0).optional().describe(inputs["stream-events-timeout-ms"])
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

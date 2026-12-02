import { DEFAULT_ROUTES, type Route } from "./fake-platform.ts"

/** A ticket as the API returns it. */
export const TICKET = {
  id: "tkt_1",
  teamId: "team_1",
  subject: "writes refused",
  status: "open",
  channel: "mcp",
  category: "technical",
  severity: "production_down",
  severityInferred: true,
  planTier: "pro",
  bestEffort: false,
  plusOnes: 0,
  knownProblemId: null,
  diagnostics: { errorCodes: ["zone_closed"] },
  dueAt: null,
  closedAt: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z"
}

/** A thread as the API returns it. */
export const THREAD = {
  ticket: TICKET,
  messages: [
    {
      id: "msg_1",
      ticketId: "tkt_1",
      authorKind: "customer",
      body: "it fails",
      createdAt: "2026-11-01T00:00:00.000Z"
    }
  ]
}

/** A known problem as the API returns it. */
export const KNOWN = {
  id: "kp_1",
  title: "writes refused in de-fra-a",
  summary: "writes fail while the zone moves",
  workaround: "retry after a minute",
  status: "open",
  errorCodes: ["zone_closed"],
  resolvedAt: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z"
}

/** The support routes, on top of the defaults. */
export const SUPPORT_ROUTES: Readonly<Record<string, Route>> = {
  ...DEFAULT_ROUTES,
  "POST /v1/teams/team_1/support/tickets": {
    status: 201,
    body: { data: { ticket: TICKET, joined: false } }
  },
  "GET /v1/teams/team_1/support/tickets": {
    status: 200,
    body: { data: { items: [TICKET], nextCursor: null } }
  },
  "GET /v1/teams/team_1/support/tickets/tkt_1": { status: 200, body: { data: THREAD } },
  "POST /v1/teams/team_1/support/tickets/tkt_1/messages": { status: 201, body: { data: THREAD } },
  "POST /v1/teams/team_1/support/tickets/tkt_1/close": {
    status: 200,
    body: { data: { ...THREAD, ticket: { ...TICKET, status: "closed" } } }
  },
  "GET /v1/known-problems": { status: 200, body: { data: { items: [KNOWN], nextCursor: null } } },
  "POST /v1/teams/team_1/support/known-problems/kp_1/subscription": {
    status: 201,
    body: { data: { knownProblemId: "kp_1", createdAt: "2026-11-01T00:00:00.000Z" } }
  },
  "DELETE /v1/teams/team_1/support/known-problems/kp_1/subscription": { status: 204 }
}

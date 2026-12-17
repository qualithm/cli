import { socketClient } from "../core/client.ts"
import { agentTools } from "./agents.ts"
import { createAuthority, listAuthorities, revokeAuthority } from "./authorities.ts"
import { automationTools } from "./automations.ts"
import { billingTools } from "./billing.ts"
import { boardTools } from "./boards.ts"
import {
  createCredential,
  issueCert,
  listCredentials,
  revokeCredential,
  rotateCredential
} from "./credentials.ts"
import { dashboardTools } from "./dashboards.ts"
import { deviceCommandTools } from "./device-commands.ts"
import { createDevice, deleteDevice, getDevice, listDevices, updateDevice } from "./devices.ts"
import { createEnrollment, listEnrollments, revokeEnrollment } from "./enrollments.ts"
import { memberTools } from "./members.ts"
import { observabilityTools } from "./observability.ts"
import { createScope, deleteScope, getScope, listScopes, updateScope } from "./scopes.ts"
import { supportTools } from "./support.ts"
import { teamTools } from "./teams.ts"
import { listApiTokens, revokeApiToken } from "./tokens.ts"
import type { Tool } from "./tool.ts"
import { waitTools } from "./waits.ts"
import { workspaceTools } from "./workspace.ts"

/**
 * Every tool, in the order `qualithm mcp` lists them. Each must be added here, or to its group's
 * list, to be served.
 */
export const TOOLS: readonly Tool[] = [
  listAuthorities,
  createAuthority,
  revokeAuthority,
  listCredentials,
  createCredential,
  issueCert,
  rotateCredential,
  revokeCredential,
  listDevices,
  getDevice,
  createDevice,
  updateDevice,
  deleteDevice,
  listEnrollments,
  createEnrollment,
  revokeEnrollment,
  ...waitTools,
  listScopes,
  getScope,
  createScope,
  updateScope,
  deleteScope,
  listApiTokens,
  revokeApiToken,
  ...teamTools,
  ...memberTools,
  ...dashboardTools,
  ...deviceCommandTools,
  ...observabilityTools,
  ...workspaceTools,
  ...automationTools,
  ...billingTools,
  ...supportTools,
  ...boardTools(socketClient()),
  ...agentTools()
]

/**
 * `management` operations no tool calls yet, each with the issue that tracks its tool. The route
 * coverage check fails on any other untooled `management` operation, and on an entry here that a
 * tool now calls.
 */
export const UNTOOLED_OPERATIONS: Readonly<Record<string, string>> = {
  createDashboardShare: "qualithm/pm#6523",
  createWebhookDelivery: "qualithm/pm#7383",
  deleteDashboardShare: "qualithm/pm#6523",
  getAutomationRun: "qualithm/pm#7383",
  getDashboardShare: "qualithm/pm#6523",
  getDeviceCommand: "qualithm/pm#7383",
  getSharedDashboard: "qualithm/pm#6523",
  getSharedDashboardAutomations: "qualithm/pm#6523",
  getSharedDashboardTelemetry: "qualithm/pm#6523",
  getSharedDashboardValues: "qualithm/pm#6523",
  streamSharedDashboardEvents: "qualithm/pm#6523"
}

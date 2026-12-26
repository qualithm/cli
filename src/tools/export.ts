import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { dirname, join, resolve } from "node:path"

import {
  ApiTokensApi,
  AuditApi,
  AuthoritiesApi,
  AutomationsApi,
  BillingApi,
  CapabilitiesApi,
  CommandsApi,
  CredentialsApi,
  DashboardsApi,
  DevicesApi,
  EnrollmentsApi,
  InvitesApi,
  MembersApi,
  PlatformError,
  ScopesApi,
  SupportApi,
  TeamsApi,
  UsageApi
} from "@qualithm/platform"
import { z } from "zod"

import { CliError, DryRunError } from "../envelope.ts"
import type { Session } from "../platform.ts"
import { unavailableZones } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import { defineTool, dryRunInput } from "./tool.ts"

const inputs = textsOf("messages-tool-inputs")
const texts = textsOf("messages-tools")

/** The file that says what an export holds. Written last, so a folder without one is unfinished. */
export const MANIFEST = "manifest.json"

/** What an export leaves out. */
const NOT_INCLUDED = [
  texts["export-omits-readings"],
  texts["export-omits-usage"],
  texts["export-omits-secrets"],
  texts["export-omits-deleted"],
  texts["export-omits-queued"],
  texts["export-omits-invoices"],
  texts["export-omits-claim-decisions"],
  texts["export-omits-working-records"]
]

/** What an export wrote, and what it couldn't or never does. */
export type TeamExport = {
  /** The folder's full path. */
  folder: string
  team: { id: string; name: string }
  /** False when `incomplete` names anything; absent on a dry run, which can't know. */
  complete?: boolean
  /** Each file and how many records it holds. Empty on a dry run. */
  files: { name: string; records: number }[]
  /** What should be there and isn't, and why. */
  incomplete: { file: string; reason: string }[]
  /** What no export holds. */
  notIncluded: readonly string[]
}

/** What an export reaches for besides the platform; tests pass their own. */
export type ExportHost = {
  now: () => Date
  sleep: (ms: number) => Promise<void>
}

const realHost: ExportHost = {
  now: () => new Date(),
  sleep: async (ms) =>
    new Promise((done) => {
      setTimeout(done, ms)
    })
}

/** How long to wait before each new try. Together they outlast the API's one-minute limit. */
const RETRY_WAITS_MS = [2_000, 10_000, 30_000, 30_000]

/** Refusals an export expects: a role's limits, a dashboard with no share link, and its own pace. */
const EXPECTED = [403, 404, 429]

const PAGE = 100

/** A call's answer as the API sent it, so a field this client doesn't know is kept. */
type RawAnswer = { raw: Response }

type Page = { items: unknown[]; nextCursor?: string | null }

/** Where an export's sections read from, and where they note what is missing. */
type Reader = {
  session: Session
  teamId: string
  answer: (call: () => Promise<RawAnswer>) => Promise<unknown>
  /** Every item of a paged list. */
  items: (call: (page: { limit: number; cursor?: string }) => Promise<RawAnswer>) => Items
  /** Every item listed under each of the parent file's records; see {@link Section.parent}. */
  each: (list: (id: string) => Items) => Items
}

type Items = AsyncGenerator<unknown, void, undefined>

type Section = {
  file: string
  /** The file whose records this one lists under, written before it. */
  parent?: string
  /** Every record, for a file holding a list. */
  list?: (reader: Reader) => Items
  /** The one record, for a file holding one. */
  one?: (reader: Reader) => Promise<unknown>
}

/** Every file, in the order written: a parent before what is listed under it. */
const SECTIONS: readonly Section[] = [
  {
    file: "team.json",
    one: async ({ session, teamId, answer }) =>
      answer(async () => session.client.api(TeamsApi).getTeamRaw({ teamId }))
  },
  {
    file: "members.json",
    list: ({ session, teamId, items }) =>
      items(async (page) => session.client.api(MembersApi).listTeamMembersRaw({ teamId, ...page }))
  },
  {
    file: "invites.json",
    list: ({ session, teamId, items }) =>
      items(async (page) => session.client.api(InvitesApi).listTeamInvitesRaw({ teamId, ...page }))
  },
  {
    file: "scopes.json",
    list: ({ session, teamId, items }) =>
      items(async (page) => session.client.api(ScopesApi).listScopesRaw({ teamId, ...page }))
  },
  {
    file: "devices.json",
    list: ({ session, teamId, items }) =>
      items(async (page) => session.client.api(DevicesApi).listDevicesRaw({ teamId, ...page }))
  },
  {
    file: "capabilities.json",
    list: ({ session, teamId, items }) =>
      items(async (page) =>
        session.client.api(CapabilitiesApi).listCapabilitiesRaw({ teamId, ...page })
      )
  },
  {
    file: "device-states.json",
    list: ({ session, teamId, items }) =>
      items(async (page) =>
        session.client.api(DevicesApi).listTeamDeviceStatesRaw({ teamId, ...page })
      )
  },
  {
    file: "device-commands.json",
    parent: "devices.json",
    list: ({ session, teamId, items, each }) =>
      each((deviceId) =>
        items(async (page) =>
          session.client.api(CommandsApi).listDeviceCommandsRaw({ teamId, deviceId, ...page })
        )
      )
  },
  {
    file: "credentials.json",
    parent: "devices.json",
    list: ({ session, teamId, items, each }) =>
      each((deviceId) =>
        items(async (page) =>
          session.client.api(CredentialsApi).listDeviceCredentialsRaw({ teamId, deviceId, ...page })
        )
      )
  },
  {
    file: "authorities.json",
    list: ({ session, teamId, items }) =>
      items(async (page) =>
        session.client.api(AuthoritiesApi).listAuthoritiesRaw({ teamId, ...page })
      )
  },
  {
    file: "enrollments.json",
    list: ({ session, teamId, items }) =>
      items(async (page) =>
        session.client.api(EnrollmentsApi).listEnrollmentsRaw({ teamId, ...page })
      )
  },
  {
    file: "dashboards.json",
    list: ({ session, teamId, items }) =>
      items(async (page) =>
        session.client.api(DashboardsApi).listDashboardsRaw({ teamId, ...page })
      )
  },
  {
    file: "dashboard-shares.json",
    parent: "dashboards.json",
    // A dashboard with no share link answers 404, which `each` reads as none.
    list: ({ session, teamId, answer, each }) =>
      each(async function* (dashboardId) {
        yield await answer(async () =>
          session.client.api(DashboardsApi).getDashboardShareRaw({ teamId, dashboardId })
        )
      })
  },
  {
    file: "automations.json",
    list: ({ session, teamId, items }) =>
      items(async (page) =>
        session.client.api(AutomationsApi).listAutomationsRaw({ teamId, ...page })
      )
  },
  {
    file: "automation-runs.json",
    parent: "automations.json",
    list: ({ session, teamId, items, each }) =>
      each((automationId) =>
        items(async (page) =>
          session.client
            .api(AutomationsApi)
            .listAutomationRunsRaw({ teamId, automationId, ...page })
        )
      )
  },
  {
    file: "api-tokens.json",
    list: ({ session, teamId, items }) =>
      items(async (page) => session.client.api(ApiTokensApi).listApiTokensRaw({ teamId, ...page }))
  },
  {
    file: "support-tickets.json",
    async *list({ session, teamId, items, answer }) {
      const support = session.client.api(SupportApi)
      for await (const ticket of items(async (page) =>
        support.listSupportTicketsRaw({ teamId, ...page })
      )) {
        // The list leaves out each ticket's messages.
        yield* unlessGone(async function* () {
          yield await answer(async () =>
            support.getSupportTicketRaw({ teamId, ticketId: idOf(ticket) })
          )
        })
      }
    }
  },
  {
    file: "usage.json",
    one: async ({ session, teamId, answer }) =>
      answer(async () => session.client.api(UsageApi).getUsageRaw({ teamId }))
  },
  {
    file: "billing.json",
    one: async ({ session, teamId, answer }) =>
      answer(async () => session.client.api(BillingApi).getBillingSummaryRaw({ teamId }))
  },
  {
    file: "invoices.json",
    list: ({ session, teamId, items }) =>
      items(async (page) => session.client.api(BillingApi).listInvoicesRaw({ teamId, ...page }))
  },
  {
    file: "audit-events.json",
    list: ({ session, teamId, items }) =>
      items(async (page) => session.client.api(AuditApi).listAuditEventsRaw({ teamId, ...page }))
  }
]

function idOf(record: unknown): string {
  return (record as { id: string }).id
}

function isRefusal(error: unknown): boolean {
  return error instanceof PlatformError && error.status === 403
}

/** Whether a call got no answer: the platform failed, or the connection did. */
function isUnanswered(error: unknown): error is PlatformError {
  return (
    error instanceof PlatformError &&
    (error.status >= 500 ||
      (error.status === 0 &&
        !(error.cause instanceof CliError) &&
        !(error.cause instanceof DryRunError)))
  )
}

/** A record's items, or none when it was deleted since it was listed. */
async function* unlessGone(items: () => Items): Items {
  try {
    yield* items()
  } catch (error) {
    // Only this code: a platform without the route answers 404 with another.
    if (!(error instanceof PlatformError && error.code === "not_found")) {
      throw error
    }
  }
}

function folderExists(folder: string): CliError {
  return new CliError(fillText(texts["export-folder-exists"], { folder }))
}

function folderFailed(folder: string, error: unknown): CliError {
  const reason = error instanceof Error ? error.message : String(error)
  return new CliError(fillText(texts["export-folder-failed"], { folder, reason }), "error")
}

/** Refuses what {@link NewFolder} would, without making anything. */
function checkNewFolder(path: string): void {
  // Not existsSync: a link to nothing is there too.
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    throw folderExists(path)
  }
  try {
    lstatSync(dirname(path))
  } catch (error) {
    throw folderFailed(path, error)
  }
}

/** A new folder only its owner can open, and the files written to it. */
class NewFolder {
  readonly path: string
  private readonly written: string[] = []

  /**
   * @param path - the folder; nothing may be there
   * @throws {CliError} when something is, or the folder can't be made
   */
  constructor(path: string) {
    this.path = path
    try {
      // Not recursive: that would accept a folder that is already there.
      mkdirSync(path, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw folderExists(path)
      }
      throw folderFailed(path, error)
    }
  }

  /** Writes a new file only its owner can read, as `write` hands over its text. */
  async file(name: string, write: (add: (text: string) => void) => Promise<void>): Promise<void> {
    const path = join(this.path, name)
    const fd = openSync(path, "wx", 0o600)
    this.written.push(path)
    try {
      await write((text) => {
        writeFileSync(fd, text)
      })
    } finally {
      closeSync(fd)
    }
  }

  /** Drops the last file written. */
  drop(): void {
    const path = this.written.pop()
    if (path !== undefined) {
      unlinkSync(path)
    }
  }

  /** Removes what this export wrote, and the folder if nothing else is in it. */
  discard(): void {
    // Each on its own, so one file that won't go doesn't keep the rest. The failure that stopped the
    // export is the one to report.
    for (const path of this.written) {
      quietly(() => {
        unlinkSync(path)
      })
    }
    quietly(() => {
      rmdirSync(this.path)
    })
  }
}

function quietly(work: () => void): void {
  try {
    work()
  } catch {
    return
  }
}

/** One file's reads: its parent's record IDs, and why any of it is missing. */
type Progress = { parentIds: readonly string[]; gaps: Set<string> }

/** Reads through one export, remembering when the platform stopped answering. */
function answering(host: ExportHost): Reader["answer"] {
  let unanswered = false
  return async (call) => {
    for (const wait of [...RETRY_WAITS_MS, undefined]) {
      try {
        const { raw } = await call()
        return ((await raw.json()) as { data: unknown }).data
      } catch (error) {
        const limited = error instanceof PlatformError && error.status === 429
        // Once a call has waited in vain, the next ones don't: a zone that is away would otherwise
        // cost that wait again for each of its devices.
        const again = limited || (isUnanswered(error) && !unanswered)
        if (!again || wait === undefined) {
          unanswered ||= isUnanswered(error)
          throw error
        }
        await host.sleep(wait)
      }
    }
    return undefined
  }
}

function readerFor(
  session: Session,
  teamId: string,
  answer: Reader["answer"],
  { parentIds, gaps }: Progress
): Reader {
  return {
    session,
    teamId,
    answer,
    async *items(call) {
      let cursor: string | undefined
      do {
        const page = (await answer(async () =>
          call({ limit: PAGE, ...(cursor === undefined ? {} : { cursor }) })
        )) as Page
        const zones = unavailableZones(page)
        if (zones.length > 0) {
          gaps.add(fillText(texts["export-zones-missing"], { zones: zones.join(", ") }))
        }
        yield* page.items
        cursor = page.nextCursor ?? undefined
      } while (cursor !== undefined)
    },
    async *each(list) {
      for (const id of parentIds) {
        try {
          yield* unlessGone(() => list(id))
        } catch (error) {
          if (!isUnanswered(error)) {
            throw error
          }
          gaps.add(texts["export-unavailable"])
        }
      }
    }
  }
}

/** Writes one section's records, noting its gaps. A list cut short is still closed. */
async function writeRecords(
  { list, one }: Section,
  reader: Reader,
  gaps: Set<string>,
  add: (text: string) => void,
  onRecord: (record: unknown) => void
): Promise<void> {
  if (one !== undefined) {
    const record = await one(reader)
    onRecord(record)
    add(`${JSON.stringify(record, null, 2)}\n`)
    return
  }
  let any = false
  add("[")
  try {
    for await (const record of list?.(reader) ?? []) {
      add(`${any ? ",\n" : "\n"}${JSON.stringify(record)}`)
      any = true
      onRecord(record)
    }
  } catch (error) {
    if (!isUnanswered(error)) {
      throw error
    }
    gaps.add(texts["export-unavailable"])
  }
  add(any ? "\n]\n" : "]\n")
}

/** Whether the exporter sees every member's API tokens, or only their own. */
function seesEveryToken(team: unknown): boolean {
  const { permissions } = team as { permissions?: unknown }
  return Array.isArray(permissions) && permissions.includes("token.revoke_any")
}

async function writeSections(
  folder: NewFolder,
  session: Session,
  teamId: string,
  host: ExportHost
): Promise<Pick<TeamExport, "files" | "incomplete">> {
  const files: TeamExport["files"] = []
  const incomplete: TeamExport["incomplete"] = []
  const ids = new Map<string, string[]>()
  const parents = new Set(SECTIONS.flatMap(({ parent }) => parent ?? []))
  const answer = answering(host)
  const sees = { everyToken: false }
  for (const section of SECTIONS) {
    const { file, parent } = section
    const gaps = new Set<string>()
    const own: string[] = []
    let records = 0
    if (parent !== undefined && incomplete.some((gap) => gap.file === parent)) {
      gaps.add(fillText(texts["export-parent-incomplete"], { file: parent }))
    }
    const parentIds = parent === undefined ? [] : (ids.get(parent) ?? [])
    const reader = readerFor(session, teamId, answer, { parentIds, gaps })
    try {
      await folder.file(file, async (add) =>
        writeRecords(section, reader, gaps, add, (record) => {
          records += 1
          if (parents.has(file)) {
            own.push(idOf(record))
          }
          if (file === "team.json") {
            sees.everyToken = seesEveryToken(record)
          }
        })
      )
      files.push({ name: file, records })
      if (file === "api-tokens.json" && !sees.everyToken) {
        gaps.add(texts["export-own-tokens"])
      }
    } catch (error) {
      if (!isRefusal(error) && !isUnanswered(error)) {
        throw error
      }
      folder.drop()
      gaps.add(texts[isRefusal(error) ? "export-role-refused" : "export-unavailable"])
    }
    ids.set(file, own)
    incomplete.push(...[...gaps].map((reason) => ({ file, reason })))
  }
  return { files, incomplete }
}

/**
 * Saves what the team owns to a new folder: one JSON file for each kind of record, and a manifest
 * naming what is there and what isn't. Only the person running it can read the files. What the
 * platform can't or won't answer for is noted, not fatal; an export that fails removes what it wrote.
 *
 * @param session - the platform connection
 * @param input - the folder, and whether to only say what would happen
 * @param host - the clock and the wait between tries
 * @returns what was written
 * @throws {CliError} when the folder exists or can't be made
 */
export async function exportTeam(
  session: Session,
  input: { folder: string; dryRun?: boolean | undefined },
  host: ExportHost = realHost
): Promise<TeamExport> {
  const path = resolve(input.folder)
  const teamId = await session.teamId()
  const { data } = await session.client.api(TeamsApi).getTeam({ teamId })
  const team = { id: data.id, name: data.name }
  const planned = {
    folder: path,
    team,
    files: [],
    incomplete: [],
    notIncluded: NOT_INCLUDED
  }
  if (input.dryRun === true) {
    checkNewFolder(path)
    return planned
  }
  const exportedAt = host.now().toISOString()
  const folder = new NewFolder(path)
  try {
    const { files, incomplete } = await session.failures.expecting(EXPECTED, async () =>
      writeSections(folder, session, teamId, host)
    )
    const result: TeamExport = {
      ...planned,
      complete: incomplete.length === 0,
      files,
      incomplete
    }
    const { folder: _, ...rest } = result
    await folder.file(MANIFEST, async (add) => {
      await Promise.resolve()
      add(`${JSON.stringify({ version: 1, exportedAt, api: session.baseUrl, ...rest }, null, 2)}\n`)
    })
    return result
  } catch (error) {
    folder.discard()
    throw error
  }
}

/** Saves a copy of what the team owns to a folder on this computer. */
export const exportTeamTool = defineTool({
  name: "export_team",
  mutating: true,
  operations: [
    "getTeam",
    "listTeamMembers",
    "listTeamInvites",
    "listScopes",
    "listDevices",
    "listCapabilities",
    "listTeamDeviceStates",
    "listDeviceCommands",
    "listDeviceCredentials",
    "listAuthorities",
    "listEnrollments",
    "listDashboards",
    "getDashboardShare",
    "listAutomations",
    "listAutomationRuns",
    "listApiTokens",
    "listSupportTickets",
    "getSupportTicket",
    "getUsage",
    "getBillingSummary",
    "listInvoices",
    "listAuditEvents"
  ],
  input: {
    folder: z.string().min(1).describe(inputs["export-team-folder"]),
    ...dryRunInput
  },
  run: async (session, input) => exportTeam(session, input)
})

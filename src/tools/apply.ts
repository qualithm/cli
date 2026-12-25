import { randomUUID } from "node:crypto"

import { DevicesApi, PlatformError } from "@qualithm/platform"
import { z } from "zod"

import { failure } from "../envelope.ts"
import type { Session } from "../platform.ts"
import { textsOf } from "../text.ts"
import { defineTool, dryRunInput } from "./tool.ts"

const inputs = textsOf("messages-tool-inputs")

/** One reconcile decision for one declared device. */
export type ApplyResult = {
  scope: string
  device: string
  action: "create" | "exists" | "would-create"
  /** The new device's id, on `create`. */
  id?: string
}

/** A scope's devices are listed this many at a time. */
const LIST_LIMIT = 100

async function deviceNames(
  session: Session,
  teamId: string,
  scopeId: string
): Promise<Set<string>> {
  const devices = session.client.api(DevicesApi)
  const names = new Set<string>()
  let cursor: string | undefined
  do {
    const { data } = await devices.listDevices({
      teamId,
      scopeId,
      limit: LIST_LIMIT,
      ...(cursor === undefined ? {} : { cursor })
    })
    for (const device of data.items) {
      names.add(device.name)
    }
    cursor = data.nextCursor ?? undefined
  } while (cursor !== undefined)
  return names
}

/**
 * Reconciles a device-as-code manifest. Idempotent: a device whose name already exists in its
 * scope is reported as `exists` and left alone; a missing one is created under its name in one
 * call, so a run that fails partway leaves nothing unnamed and can be run again. On a dry run each
 * missing device is reported as `would-create` and nothing is sent.
 */
export const applyManifest = defineTool({
  name: "apply_manifest",
  mutating: true,
  operations: ["createDevice", "listDevices"],
  input: {
    scopes: z
      .array(
        z.object({
          id: z.string().min(1).describe(inputs["apply-manifest-scopes-id"]),
          devices: z
            .array(
              z.object({
                name: z.string().min(1).describe(inputs["apply-manifest-scopes-devices-name"])
              })
            )
            .describe(inputs["apply-manifest-scopes-devices"])
        })
      )
      .min(1)
      .describe(inputs["apply-manifest-scopes"]),
    ...dryRunInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    const devices = session.client.api(DevicesApi)
    const results: ApplyResult[] = []
    for (const scope of input.scopes) {
      const existing = await deviceNames(session, teamId, scope.id)
      for (const { name } of scope.devices) {
        if (existing.has(name)) {
          results.push({ scope: scope.id, device: name, action: "exists" })
          continue
        }
        try {
          // The key is new for each create, never derived from the name: the platform replays a
          // key's first answer for 24 hours, so a fixed key would answer for a device deleted
          // since. Across runs the scope's unique names are what prevent a duplicate.
          const { data } = await devices.createDevice({
            teamId,
            idempotencyKey: randomUUID(),
            createDeviceRequest: { scopeId: scope.id, name }
          })
          results.push({ scope: scope.id, device: name, action: "create", id: data.id })
        } catch (error) {
          if (failure(error).dryRun === true) {
            results.push({ scope: scope.id, device: name, action: "would-create" })
          } else if (error instanceof PlatformError && error.code === "name_taken") {
            // Created since the list was read, by another run or an earlier one still finishing.
            results.push({ scope: scope.id, device: name, action: "exists" })
          } else {
            throw error
          }
        }
      }
    }
    return results
  }
})

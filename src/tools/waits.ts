import { DevicesApi, type DeviceState, type Enrollment, EnrollmentsApi } from "@qualithm/platform"
import { z } from "zod"

import { CliError } from "../envelope.ts"
import type { Session } from "../platform.ts"
import { unavailableZones } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import { defineTool } from "./tool.ts"

const texts = textsOf("messages-tools")
const inputs = textsOf("messages-tool-inputs")

const LIST_LIMIT = 100

/** How often a wait asks the platform again, and how it pauses; tests replace both. */
export const waitPacing = {
  intervalMs: 2000,
  sleep: async (ms: number): Promise<void> => {
    await new Promise((resolve) => {
      setTimeout(resolve, ms)
    })
  }
}

const timeoutInput = {
  timeoutSeconds: z
    .number()
    .int()
    .min(1)
    .max(3600)
    .optional()
    .describe(inputs["timeout-input-timeout-seconds"])
}

/**
 * Asks `check` until it returns a value or the time runs out.
 *
 * @param timeoutSeconds - how long to keep asking
 * @param timedOut - the time-out message: what didn't happen, then what to do
 * @param check - one look; `undefined` means not yet
 * @returns what `check` returned
 * @throws CliError with code `timeout` once the time runs out
 */
export async function until<T>(
  timeoutSeconds: number,
  timedOut: string,
  check: () => Promise<T | undefined>
): Promise<T> {
  const deadline = Date.now() + timeoutSeconds * 1000
  for (;;) {
    const found = await check()
    if (found !== undefined) {
      return found
    }
    const left = deadline - Date.now()
    if (left <= 0) {
      throw new CliError(timedOut, "timeout")
    }
    await waitPacing.sleep(Math.min(waitPacing.intervalMs, left))
  }
}

/**
 * A device's latest state, read from the team's list.
 *
 * @param session - the platform
 * @param deviceId - the device
 * @returns its state, or `undefined` before it first connects
 */
export async function deviceState(
  session: Session,
  deviceId: string
): Promise<DeviceState | undefined> {
  const teamId = await session.teamId()
  const devices = session.client.api(DevicesApi)
  let cursor: string | undefined
  do {
    const { data } = await devices.listTeamDeviceStates({
      teamId,
      limit: LIST_LIMIT,
      ...(cursor === undefined ? {} : { cursor })
    })
    const state = data.items.find((s) => s.deviceId === deviceId)
    if (state !== undefined) {
      return state
    }
    cursor = data.nextCursor ?? undefined
  } while (cursor !== undefined)
  return undefined
}

/**
 * One claim code, read from the list.
 *
 * @returns the claim code, or `undefined` when a zone that may hold it gave no answer
 * @throws CliError `not_found` when every zone answered and none has it
 */
async function enrollment(session: Session, enrollmentId: string): Promise<Enrollment | undefined> {
  const teamId = await session.teamId()
  const enrollments = session.client.api(EnrollmentsApi)
  let cursor: string | undefined
  do {
    const { data } = await enrollments.listEnrollments({
      teamId,
      limit: LIST_LIMIT,
      ...(cursor === undefined ? {} : { cursor })
    })
    const found = data.items.find((e) => e.id === enrollmentId)
    if (found !== undefined || unavailableZones(data).length > 0) {
      return found
    }
    cursor = data.nextCursor ?? undefined
  } while (cursor !== undefined)
  throw new CliError(fillText(texts["claim-code-not-found"], { id: enrollmentId }), "not_found")
}

/** Waits until a device is online, then returns its state. */
export const waitForDevice = defineTool({
  name: "wait_for_device",
  mutating: false,
  operations: ["getDevice", "listTeamDeviceStates"],
  input: {
    deviceId: z.string().min(1).describe(inputs["wait-for-device-device-id"]),
    ...timeoutInput
  },
  run: async (session, input) => {
    const teamId = await session.teamId()
    // A wrong id fails now with not_found rather than at the time-out.
    const { data: device } = await session.client
      .api(DevicesApi)
      .getDevice({ teamId, deviceId: input.deviceId })
    // A member's park holds until a member lifts it; an idle park lifts when the device connects.
    if (device.parkedReason === "member") {
      throw new CliError(fillText(texts["device-parked"], { id: input.deviceId }), "conflict")
    }
    return until(
      input.timeoutSeconds ?? 300,
      fillText(texts["device-not-online"], { id: input.deviceId }),
      async () => {
        const state = await deviceState(session, input.deviceId)
        return state?.online === true ? state : undefined
      }
    )
  }
})

/** Waits until a device uses a claim code, then returns the claim code and device. */
export const waitForEnrollment = defineTool({
  name: "wait_for_enrollment",
  mutating: false,
  operations: ["getDevice", "listEnrollments"],
  input: {
    enrollmentId: z.string().min(1).describe(inputs["wait-for-enrollment-enrollment-id"]),
    ...timeoutInput
  },
  run: async (session, input) => {
    const claimed = await until(
      input.timeoutSeconds ?? 300,
      fillText(texts["claim-code-unused"], { id: input.enrollmentId }),
      async () => {
        const found = await enrollment(session, input.enrollmentId)
        if (found === undefined) {
          return undefined
        }
        if (found.status === "revoked") {
          throw new CliError(texts["claim-code-revoked"], "conflict")
        }
        if (found.status === "pending" && found.expiresAt.getTime() <= Date.now()) {
          throw new CliError(texts["claim-code-expired"], "conflict")
        }
        return found.status === "claimed" && found.claimedDeviceId !== null ? found : undefined
      }
    )
    const teamId = await session.teamId()
    const { data: device } = await session.client
      .api(DevicesApi)
      .getDevice({ teamId, deviceId: claimed.claimedDeviceId ?? "" })
    return { enrollment: claimed, device }
  }
})

/** The wait tools, in the order `qualithm mcp` lists them. */
export const waitTools = [waitForEnrollment, waitForDevice]

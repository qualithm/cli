import type { DeviceState } from "@qualithm/platform"

import { type Project, startProject } from "../board/starter.ts"
import type { DeployResult, ProbeResult } from "../core/boards.ts"
import type { CoreClient } from "../core/client.ts"
import { virtualSerial } from "../core/virtual.ts"
import { CliError } from "../envelope.ts"
import type { Session } from "../platform.ts"
import { fillText, textsOf } from "../text.ts"
import { type BoardToolOptions, boardTools } from "./boards.ts"
import type { Provisioned } from "./provision.ts"
import type { Tool } from "./tool.ts"
import { deviceState, until, waitForEnrollment } from "./waits.ts"

const texts = textsOf("messages-tools")

/** What a first device needs; the scope and Wi-Fi are found as a deploy finds them. */
export type FirstDeviceRequest = {
  /** The project's folder; a starter project is written when it's missing or empty. */
  dir: string
  /** Which board, when several are plugged in. */
  serialNumber?: string
  /** Use this computer as the device, with no board. */
  virtual?: boolean
  scopeId?: string
  wifiNetwork?: string
  /** How long to wait for the device to connect, and again for its first reading. */
  timeoutSeconds?: number
}

/** A step that finished, in the order they happen. */
export type FirstDeviceStep = "project" | "deployed" | "connected" | "reading"

/** A device that is online, with what got it there. */
export type FirstDevice = {
  project: Project
  deployed: DeployResult & { provisioned?: Provisioned }
  /** The device's state with its first reading. */
  state: DeviceState
}

const DEFAULT_TIMEOUT_S = 300

function deployTool(client: CoreClient, options: BoardToolOptions): Tool {
  const found = boardTools(client, options).find((tool) => tool.name === "deploy_project")
  if (found === undefined) {
    throw new CliError(fillText(texts["tool-missing"], { name: "deploy_project" }), "error")
  }
  return found
}

/**
 * Takes a plugged-in board, or this computer, to a device that is online and has sent a reading:
 * a project, a deploy, then a wait for the claim and for the reading.
 *
 * @param session - the signed-in platform connection
 * @param client - the device core
 * @param request - what to connect
 * @param options - how the deploy finds Wi-Fi details and the SDK
 * @param onStep - told as each step finishes
 * @returns the device with its first reading
 * @throws {CliError} `timeout` when the device doesn't connect or send a reading in time, and what
 *   a deploy or a claim refuses with
 */
export async function connectFirstDevice(
  session: Session,
  client: CoreClient,
  request: FirstDeviceRequest,
  options: Omit<BoardToolOptions, "onClaimCode"> = {},
  onStep: (step: FirstDeviceStep, project: Project) => void = () => undefined
): Promise<FirstDevice> {
  const { timeoutSeconds = DEFAULT_TIMEOUT_S, dir, ...target } = request
  const virtual = request.virtual === true
  const project = await startProject(dir)
  onStep("project", project)
  const serialNumber = virtual ? virtualSerial(project.dir) : request.serialNumber
  const probe = async (): Promise<ProbeResult> =>
    (await client.send({
      verb: "probe",
      ...(serialNumber === undefined ? {} : { serialNumber })
    })) as ProbeResult
  const held = await probe()
  const known = held.device
  if (held.credential && known === undefined) {
    throw new CliError(
      virtual
        ? fillText(texts["virtual-device-unknown"], { path: project.dir })
        : texts["device-unknown"],
      "conflict"
    )
  }
  if (known !== undefined && known.teamId !== (await session.teamId())) {
    throw new CliError(texts["device-in-other-team"], "conflict")
  }
  // A device that was claimed before is heard from again when this moves on.
  const before = known === undefined ? undefined : await deviceState(session, known.deviceId)
  if (before !== undefined && request.wifiNetwork !== undefined) {
    throw new CliError(fillText(texts["board-has-wifi"], { id: before.deviceId }), "conflict")
  }
  // A board that kept its Wi-Fi details but never connected may hold a wrong passphrase, so a
  // person is asked for it again.
  const wifiNetwork =
    request.wifiNetwork ??
    (held.credential || options.wifi === undefined ? undefined : held.wifiNetwork)
  let enrollmentId: string | undefined
  const deploy = deployTool(client, {
    ...options,
    onClaimCode: (id) => {
      enrollmentId = id
    }
  })
  const deployed = (await deploy.run(session, {
    dir: project.dir,
    ...target,
    ...(wifiNetwork !== undefined && { wifiNetwork })
  })) as FirstDevice["deployed"]
  onStep("deployed", project)

  const heard = (now: DeviceState | undefined): now is DeviceState =>
    now?.online === true &&
    (now.deviceId !== before?.deviceId || now.lastSeenAt > before.lastSeenAt)
  const connected = async (): Promise<string> => {
    if (virtual) {
      // This computer's own credential file says which device it is, however it was claimed: one
      // left running may have used an earlier code just before this deploy.
      return until(timeoutSeconds, texts["virtual-not-connected"], async () => {
        const id = (await probe()).device?.deviceId
        return id !== undefined && heard(await deviceState(session, id)) ? id : undefined
      })
    }
    if (enrollmentId !== undefined) {
      const network = deployed.provisioned?.wifiNetwork ?? ""
      return claimedDevice(session, enrollmentId, network, timeoutSeconds)
    }
    const id = known?.deviceId ?? ""
    return until(timeoutSeconds, fillText(texts["known-device-not-connected"], { id }), async () =>
      heard(await deviceState(session, id)) ? id : undefined
    )
  }
  const deviceId = await connected()
  onStep("connected", project)
  const state = await until(
    timeoutSeconds,
    fillText(texts["no-first-reading"], { id: deviceId }),
    async () => {
      const now = await deviceState(session, deviceId)
      return heard(now) && Object.keys(now.metrics).length > 0 ? now : undefined
    }
  )
  onStep("reading", project)
  return { project, deployed, state }
}

/** The device that used a new claim code, once it has. */
async function claimedDevice(
  session: Session,
  enrollmentId: string,
  network: string,
  timeoutSeconds: number
): Promise<string> {
  try {
    const { device } = (await waitForEnrollment.run(session, {
      enrollmentId,
      timeoutSeconds
    })) as { device: { id: string } }
    return device.id
  } catch (error) {
    if (error instanceof CliError && error.code === "timeout") {
      throw new CliError(fillText(texts["board-not-connected"], { network }), "timeout")
    }
    throw error
  }
}

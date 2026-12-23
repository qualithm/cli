import { defaultFirmwareConfig, type FirmwareConfig, loadPinned } from "./firmware.ts"
import type { ProjectFile } from "./sync.ts"

/** One file of the device SDK, pinned by its checksum. */
export type SdkFile = {
  /** Absolute on the board, under `/lib` where MicroPython imports from. */
  path: string
  url: string
  /** The file's SHA-256, lowercase hex. */
  sha256: string
}

/** A device SDK release and the packages it needs, as `mip` would install them. */
export type Sdk = {
  version: string
  files: readonly SdkFile[]
}

const RELEASE = "https://github.com/qualithm/device-sdk-py/releases/download"
const INDEX = "https://micropython.org/pi/v2/file"

const sdkFile = (version: string, module: string, sha256: string): SdkFile => ({
  path: `/lib/qualithm_device/${module}.mpy`,
  url: `${RELEASE}/${version}/qualithm_device.${module}.mpy`,
  sha256
})

const indexFile = (path: string, sha256: string): SdkFile => ({
  path,
  url: `${INDEX}/${sha256.slice(0, 2)}/${sha256.slice(0, 8)}`,
  sha256
})

const SDK_VERSION = "0.13.0"

/** Each module of the release and its SHA-256. */
const SDK_MODULES: readonly (readonly [string, string])[] = [
  ["__init__", "a6e1ded27f6788b490317eb4be04206629e8a7954c821c827b0e8eb2f2199937"],
  ["_backoff", "3c0b27a67c715971fac0106b128874561a3e3ebe03045eec283da994cbbb6c5b"],
  ["_capability", "4ee390c5d06f6e0f50123b257aeb9adeed2b52008882bd0b27da1c915d70f109"],
  ["_credential", "0b79a07410cac8549dca50079c0986b09e1ddf46d9c7de58bafc916f29012f75"],
  ["_device", "dbfc6a8cfd64995acd6a3ea94d436c7b5bad85d11b742fee24f9bf898fcc9e10"],
  ["_errors", "10576c9221478484aa5dd051c9a07bbea91a6e7c0d4db45c205de5fe3aaffaf0"],
  ["_micropython", "e2bf74824fbb8190112c3e9b52e7387b0407bb3940a7b481134058867f97b319"],
  ["_onboard", "5942aee4e520080d5909cdcb607a1818ab87c08b29eef43a5632cded099ebc45"],
  ["_provision", "7f45a3e19ebd69d40aa834d380543cf9345e4f00a0b1e4be7c65c6257c43664d"],
  ["_roots", "76c07bf0f2b9267b8ed3cc5f96800b4c690bde6dd78dcf600d4d73093c15c0a8"],
  ["_subject", "2799b08217eaff44716d3aeb0cc1b944bf0726eb52a383c2346871bc24798b43"],
  ["_time", "7af5a7a627e00423dd4908dcb34cc3814a8fae6ef0a539fad15e3b4a10c1a9ab"],
  ["board", "921c8a6f5eaff3e0f606b7cd95deb93a9b7fa82db7936839724d57ba01401ebd"],
  ["esp32", "a95b3981aeca23f140495602b086a39f6e17bd31e67aed246b78da4e731fe146"],
  ["interfaces", "f2c0224899abdb26ea68b0fa882fe7b5440aacdf5c12e67af28a1d20df34e526"],
  ["pico", "02380f2990d178782ba553fdcb7043b7ae7cee8663960ac1d5cac96ebb93ef19"],
  ["ui", "6855b6b90dcf742314fea3b4c355d1f158187282c98ab8bfa69014af545cd270"],
  ["virtual", "dfbf8fb4fb97366af26dae21fc0b96f8aa954729a5300a07443d0a7598be9b4b"]
]

/** The Qualithm Device SDK for MicroPython, built for the MicroPython deploy flashes. */
export const DEVICE_SDK: Sdk = {
  version: SDK_VERSION,
  files: [
    ...SDK_MODULES.map(([module, sha256]) => sdkFile(SDK_VERSION, module, sha256)),
    // umqtt.simple 1.8.0 from micropython-lib, the SDK's one dependency.
    indexFile("/lib/ssl.mpy", "d53a3211a6645705f915f879200eda2ecd93d95964efc154c0c9ed6e6c361405"),
    indexFile(
      "/lib/umqtt/simple.mpy",
      "9240e244db5bceea7a43b7579a8e473cfad72a67ba07e027e421c512b06b90b3"
    )
  ]
}

/** The SDK's own package on the board, which a Qualithm firmware may freeze in instead. */
export const SDK_PACKAGE_DIR = "/lib/qualithm_device"

/**
 * The board-side check for an SDK frozen into the firmware: prints the release the firmware's
 * `qualithm_firmware` module names, or an empty line on firmware without one.
 */
export const FROZEN_SDK_PROBE = `try:
    import qualithm_firmware
    print(qualithm_firmware.SDK_VERSION)
except ImportError:
    print("")`

/** Folders on the board that hold only the SDK, so a deploy clears anything else in them. */
export const SDK_DIRS = [SDK_PACKAGE_DIR, "/lib/umqtt"] as const

/** Folders and files on the board that belong to the SDK a deploy installs. */
export const SDK_PATHS = [...SDK_DIRS.map((d) => `${d}/`), "/lib/ssl.mpy"] as const

/**
 * Says whether a path on the board belongs to the SDK a deploy installs.
 *
 * @param path - absolute on the board
 * @returns true when a project may not hold it
 */
export function isSdkPath(path: string): boolean {
  return SDK_PATHS.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p))
}

/**
 * Returns the SDK's files, from the cache or by downloading them, each checked against its
 * pinned checksum.
 *
 * @param sdk - the release
 * @param config - cache folder and download
 * @returns the files, at their paths on the board
 * @throws {CliError} when a download fails or doesn't match
 */
export async function loadSdk(
  sdk: Sdk = DEVICE_SDK,
  config: FirmwareConfig = defaultFirmwareConfig
): Promise<ProjectFile[]> {
  const label = `Qualithm Device SDK ${sdk.version}`
  return Promise.all(
    sdk.files.map(async (file) => ({
      path: file.path,
      bytes: await loadPinned(
        { label: `${label} (${file.path})`, url: file.url, sha256: file.sha256, ext: ".mpy" },
        config
      )
    }))
  )
}

/** A device SDK release, its files loaded and checked, as a deploy sends it to the core. */
export type LoadedSdk = {
  version: string
  files: ProjectFile[]
}

/**
 * Loads the device SDK release a deploy installs, from the cache or by downloading it.
 *
 * @param sdk - the release; the one this CLI pins by default
 * @param config - cache folder and download
 * @returns the release and its files
 * @throws {CliError} when a download fails or doesn't match
 */
export async function loadDeviceSdk(
  sdk: Sdk = DEVICE_SDK,
  config: FirmwareConfig = defaultFirmwareConfig
): Promise<LoadedSdk> {
  return { version: sdk.version, files: await loadSdk(sdk, config) }
}

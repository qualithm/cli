/**
 * The notices a release ships for the packages a binary bundles, whose licenses ask for them.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/** The file's name, in each platform package and on the release. */
export const NOTICES_FILE = "THIRD_PARTY_NOTICES.txt"

/** A bundled package: its name, version, license, and the text of its license files. */
export type Notice = { name: string; version: string; license: string; text: string }

const MODULES = "node_modules/"
const NOTICE_FILE = /^(licen[cs]e|copying|notice)/i
const RULE = "=".repeat(80)

/**
 * @param inputs - every file a bundle holds, by path
 * @returns the folder of each package one comes from, once each
 */
export function bundledPackages(inputs: readonly string[]): string[] {
  const folders = new Set<string>()
  for (const input of inputs) {
    const path = input.replaceAll("\\", "/")
    const at = path.lastIndexOf(MODULES)
    if (at === -1) {
      continue
    }
    const from = at + MODULES.length
    const parts = path.slice(from).split("/")
    folders.add(path.slice(0, from) + parts.slice(0, path[from] === "@" ? 2 : 1).join("/"))
  }
  return [...folders].sort()
}

/**
 * @param folder - a package's folder
 * @returns its notice
 * @throws Error when it has no license file, since there would be no notice to pass on
 */
export function readNotice(folder: string): Notice {
  const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
    name: string
    version: string
    license?: string
  }
  const files = readdirSync(folder)
    .filter((file) => NOTICE_FILE.test(file))
    .sort()
  if (files.length === 0) {
    throw new Error(`${manifest.name}@${manifest.version} is bundled but has no license file`)
  }
  return {
    name: manifest.name,
    version: manifest.version,
    license: manifest.license ?? "see below",
    text: files.map((file) => readFileSync(join(folder, file), "utf8").trim()).join("\n\n")
  }
}

/**
 * @param notices - each bundled package's notice
 * @param runtime - the notice of the runtime the binary holds
 * @returns the file's text: the runtime, then each package once, by name; our own are left out
 */
export function noticesText(notices: readonly Notice[], runtime: Notice): string {
  const once = new Map(
    notices
      .filter(({ name }) => !name.startsWith("@qualithm/"))
      .map((notice) => [`${notice.name}@${notice.version}`, notice])
  )
  const sorted = [...once.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
  const sections = [runtime, ...sorted.map(([, notice]) => notice)].map(
    ({ name, version, license, text }) =>
      `${RULE}\n${name} ${version}\nLicense: ${license}\n${RULE}\n\n${text}\n`
  )
  return `The Qualithm CLI binary includes the software below, under these licenses.\n\n${sections.join("\n")}`
}

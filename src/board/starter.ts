import { mkdir, readdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { CliError } from "../envelope.ts"
import { fillText, textsOf } from "../text.ts"

const texts = textsOf("messages-tools")

/** The file a board runs at start. */
export const MAIN = "main.py"

/** A first program: send the board's own readings every minute. It runs on any supported board. */
export const STARTER = `import time

from qualithm_device import board

device = board.start()
while True:
    device.publish_reading(board.system_info())
    device.poll()
    device.renew_if_due()
    time.sleep(60)
`

/** The project a first deploy sends. */
export type Project = {
  /** The folder, as an absolute path. */
  dir: string
  /** Whether the starter program was written, rather than found. */
  created: boolean
}

/**
 * Looks at the folder a project would be in, changing nothing.
 *
 * @param path - the folder, which may not exist yet
 * @returns the project; `created` says the starter program would be written
 * @throws {CliError} `usage` when the folder holds other files but no program, since a deploy
 *   would put them all on the board
 */
export async function findProject(path: string): Promise<Project> {
  const dir = resolve(path)
  const names: string[] = await readdir(dir).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [] as string[]
    }
    throw error
  })
  if (names.includes(MAIN)) {
    return { dir, created: false }
  }
  if (names.some((name) => !name.startsWith("."))) {
    throw new CliError(fillText(texts["starter-folder-in-use"], { path: dir }))
  }
  return { dir, created: true }
}

/**
 * Finds the project in a folder, or starts one there. A program that is there is never changed.
 *
 * @param path - the folder; made when missing
 * @returns the project
 * @throws {CliError} `usage` when the folder holds other files but no program, since a deploy
 *   would put them all on the board
 */
export async function startProject(path: string): Promise<Project> {
  const project = await findProject(path)
  if (project.created) {
    await mkdir(project.dir, { recursive: true })
    // Fails, rather than overwrites, if the file appeared since.
    await writeFile(join(project.dir, MAIN), STARTER, { flag: "wx" })
  }
  return project
}

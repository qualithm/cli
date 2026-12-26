import { table } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import { exportTeamTool, type TeamExport } from "../tools/export.ts"
import type { Command } from "./command.ts"

const texts = textsOf("messages-commands")

function omitted({ notIncluded }: TeamExport): string {
  return `${texts["export-omits"]}\n${notIncluded.map((item) => `  ${item}\n`).join("")}`
}

/** `qualithm export`: save a copy of what the team owns to a new folder. */
export const exportCommands: readonly Command[] = [
  {
    path: ["export"],
    tool: exportTeamTool,
    options: {},
    toInput: ({ positionals }) => ({
      folder: positionals[0] ?? `qualithm-export-${new Date().toISOString().slice(0, 10)}`
    }),
    human: (data: unknown, input: Record<string, unknown>): string => {
      const result = data as TeamExport
      const names = { name: result.team.name, folder: result.folder }
      if (input.dryRun === true) {
        return `${fillText(texts["export-planned"], names)}\n${omitted(result)}`
      }
      return [
        table([
          ["FILE", "RECORDS"],
          ...result.files.map(({ name, records }) => [name, String(records)])
        ]),
        `${fillText(texts[result.complete === true ? "exported" : "exported-in-part"], names)}\n`,
        ...result.incomplete.map((gap) => `${fillText(texts["export-incomplete"], gap)}\n`),
        omitted(result),
        `${texts["export-private"]}\n`
      ].join("")
    }
  }
]

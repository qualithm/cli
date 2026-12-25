import { cliText } from "../_hub/cli-text.ts"
import { CliError } from "../envelope.ts"
import { fillText } from "../text.ts"
import { updateCapability } from "../tools/workspace.ts"
import { type Command, type ParsedArgs, requirePositional, stringOption } from "./command.ts"

const { texts } = cliText["messages-commands"]

/** `qualithm capability …`: rename and retag device capabilities; `--tags` takes a comma-separated list. */
export const capabilityCommands: readonly Command[] = [
  {
    path: ["capability", "update"],
    aliases: ["patch"],
    tool: updateCapability,
    options: {
      name: { type: "string" },
      "clear-name": { type: "boolean" },
      tags: { type: "string" },
      "clear-tags": { type: "boolean" }
    },
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => {
      const capabilityId = requirePositional(positionals, 0, texts["capability-id"])
      const name = stringOption(values, "name")
      const clearName = values["clear-name"] === true
      const tags = stringOption(values, "tags")
      const clearTags = values["clear-tags"] === true
      if (name !== undefined && clearName) {
        throw new CliError(
          fillText(texts["flags-conflict"], { first: "--name", second: "--clear-name" })
        )
      }
      if (tags !== undefined && clearTags) {
        throw new CliError(
          fillText(texts["flags-conflict"], { first: "--tags", second: "--clear-tags" })
        )
      }
      if (name === undefined && !clearName && tags === undefined && !clearTags) {
        throw new CliError(texts["capability-change-missing"])
      }
      const input: Record<string, unknown> = { capabilityId }
      if (clearName || name !== undefined) {
        input.name = clearName ? null : name
      }
      if (clearTags) {
        input.tags = []
      } else if (tags !== undefined) {
        input.tags = tags
          .split(",")
          .map((t) => t.trim())
          .filter((t) => t !== "")
      }
      return input
    },
    human: (_data, input) =>
      `${fillText(texts["capability-updated"], { id: String(input.capabilityId) })}\n`
  }
]

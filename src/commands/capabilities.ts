import { CliError } from "../envelope.ts"
import { updateCapability } from "../tools/workspace.ts"
import { type Command, type ParsedArgs, requirePositional, stringOption } from "./command.ts"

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
      const capabilityId = requirePositional(positionals, 0, "capability id")
      const name = stringOption(values, "name")
      const clearName = values["clear-name"] === true
      const tags = stringOption(values, "tags")
      const clearTags = values["clear-tags"] === true
      if (name !== undefined && clearName) {
        throw new CliError("--name and --clear-name can't be used together")
      }
      if (tags !== undefined && clearTags) {
        throw new CliError("--tags and --clear-tags can't be used together")
      }
      if (name === undefined && !clearName && tags === undefined && !clearTags) {
        throw new CliError("set --name, --clear-name, --tags or --clear-tags")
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
    human: (_data, input) => `capability ${String(input.capabilityId)} updated\n`
  }
]

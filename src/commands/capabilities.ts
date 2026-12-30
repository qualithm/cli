import type { Capability, CapabilityPage } from "@qualithm/platform"

import { CliError } from "../envelope.ts"
import { dash, table } from "../table.ts"
import { fillText, textsOf } from "../text.ts"
import { listCapabilities, updateCapability } from "../tools/workspace.ts"
import {
  commaList,
  type Command,
  PAGE_OPTIONS,
  pageArgs,
  type ParsedArgs,
  requirePositional,
  stringOption
} from "./command.ts"

const texts = textsOf("messages-commands")

/**
 * Capabilities as a table: what each device reports or can be told to do.
 *
 * @param items - the capabilities
 * @returns the table
 */
export function capabilitiesTable(items: readonly Capability[]): string {
  return table([
    ["ID", "DEVICE", "CAPABILITY", "TYPE", "NAME", "TAGS"],
    ...items.map((c) => [c.id, c.deviceId, c.key, c.type, dash(c.name), dash(c.tags.join(","))])
  ])
}

/** `qualithm capability …`: list, rename and retag device capabilities; `--tags` takes a comma-separated list. */
export const capabilityCommands: readonly Command[] = [
  {
    path: ["capability", "list"],
    aliases: ["ls"],
    tool: listCapabilities,
    options: {
      type: { type: "string" },
      tag: { type: "string" },
      key: { type: "string" },
      ...PAGE_OPTIONS
    },
    toInput: ({ values }) => ({
      type: stringOption(values, "type"),
      tag: stringOption(values, "tag"),
      key: stringOption(values, "key"),
      ...pageArgs(values)
    }),
    human: (data: unknown): string => capabilitiesTable((data as CapabilityPage).items)
  },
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
        input.tags = commaList(tags)
      }
      return input
    },
    human: (_data, input) =>
      `${fillText(texts["capability-updated"], { id: String(input.capabilityId) })}\n`
  }
]

import type { Scope, ScopePage } from "@qualithm/platform"

import { cliText } from "../_hub/cli-text.ts"
import { CliError } from "../envelope.ts"
import { dash, table, when } from "../table.ts"
import { fillText } from "../text.ts"
import { createScope, deleteScope, getScope, listScopes, updateScope } from "../tools/scopes.ts"
import {
  type Command,
  intOption,
  type ParsedArgs,
  requirePositional,
  stringOption
} from "./command.ts"

const { texts } = cliText["messages-commands"]

/** `qualithm scope …`: list, inspect, create, rename and delete scopes. */
export const scopeCommands: readonly Command[] = [
  {
    path: ["scope", "list"],
    aliases: ["ls"],
    tool: listScopes,
    options: {
      zone: { type: "string" },
      parent: { type: "string" },
      cursor: { type: "string" },
      limit: { type: "string" }
    },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => ({
      zone: stringOption(values, "zone"),
      parentId: stringOption(values, "parent"),
      cursor: stringOption(values, "cursor"),
      limit: intOption(values, "limit")
    }),
    human: (data: unknown): string =>
      table([
        ["ID", "NAME", "ZONE", "PARENT", "DEVICES"],
        ...(data as ScopePage).items.map((s) => [
          s.id,
          s.name,
          s.zone,
          dash(s.parentId),
          String(s.deviceTotal ?? 0)
        ])
      ])
  },
  {
    path: ["scope", "get"],
    aliases: ["show"],
    tool: getScope,
    options: {},
    toInput: ({ positionals }: ParsedArgs): Record<string, unknown> => ({
      scopeId: requirePositional(positionals, 0, texts["scope-id"])
    }),
    human: (data: unknown): string => {
      const scope = data as Scope
      return table([
        ["id", scope.id],
        ["name", scope.name],
        ["zone", scope.zone],
        ["parentId", dash(scope.parentId)],
        ["deviceTotal", String(scope.deviceTotal ?? 0)],
        ["createdAt", when(scope.createdAt)]
      ])
    }
  },
  {
    path: ["scope", "create"],
    aliases: ["new"],
    tool: createScope,
    options: { name: { type: "string" }, zone: { type: "string" }, parent: { type: "string" } },
    toInput: ({ values }: ParsedArgs): Record<string, unknown> => {
      const name = stringOption(values, "name")
      if (name === undefined) {
        throw new CliError(fillText(texts["argument-missing"], { argument: "--name" }))
      }
      const zone = stringOption(values, "zone")
      const parentId = stringOption(values, "parent")
      if ((zone === undefined) === (parentId === undefined)) {
        throw new CliError(texts["scope-parent-missing"])
      }
      return { name, zone, parentId }
    },
    human: (data: unknown): string => {
      const scope = data as Scope
      return `${fillText(texts["scope-created"], { id: scope.id, name: scope.name, zone: scope.zone })}\n`
    }
  },
  {
    path: ["scope", "update"],
    aliases: ["patch"],
    tool: updateScope,
    options: { name: { type: "string" } },
    toInput: ({ values, positionals }: ParsedArgs): Record<string, unknown> => {
      const scopeId = requirePositional(positionals, 0, texts["scope-id"])
      const name = stringOption(values, "name")
      if (name === undefined) {
        throw new CliError(fillText(texts["argument-missing"], { argument: "--name" }))
      }
      return { scopeId, name }
    },
    human: (_data, input) =>
      `${fillText(texts["scope-renamed"], { id: String(input.scopeId), name: String(input.name) })}\n`
  },
  {
    path: ["scope", "delete"],
    aliases: ["rm"],
    tool: deleteScope,
    options: {},
    toInput: ({ positionals }: ParsedArgs): Record<string, unknown> => ({
      scopeId: requirePositional(positionals, 0, texts["scope-id"])
    }),
    human: (_data, input) => `${fillText(texts["scope-deleted"], { id: String(input.scopeId) })}\n`
  }
]

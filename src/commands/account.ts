import type { Account, CommunicationPreferences } from "@qualithm/platform"

import { appLink, nextSteps } from "../next.ts"
import { table, when, yesNo } from "../table.ts"
import { textsOf } from "../text.ts"
import { getAccount, getCommunicationPreferences } from "../tools/workspace.ts"
import type { Command } from "./command.ts"

const texts = textsOf("messages-commands")

const NO_INPUT = (): Record<string, unknown> => ({})

/** `qualithm account …`: the signed-in account and the email it has asked for. */
export const accountCommands: readonly Command[] = [
  {
    path: ["account", "get"],
    aliases: ["show"],
    tool: getAccount,
    options: {},
    toInput: NO_INPUT,
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const account = data as Account
      return (
        table([
          ["id", account.id],
          ["name", account.name],
          ["email", account.email],
          ["createdAt", when(account.createdAt)]
        ]) + nextSteps([texts["open-it"], appLink(app, "account")])
      )
    }
  },
  {
    path: ["account", "preferences"],
    tool: getCommunicationPreferences,
    options: {},
    toInput: NO_INPUT,
    human: (data: unknown, _input: Record<string, unknown>, app?: string): string => {
      const preferences = data as CommunicationPreferences
      return (
        table([
          [texts["emails-news"], yesNo(preferences.productNewsPromotions)],
          [texts["emails-articles"], yesNo(preferences.blogArticles)],
          [texts["emails-guides"], yesNo(preferences.educationResources)],
          [texts["emails-events"], yesNo(preferences.events)]
        ]) + nextSteps([texts["change-it"], appLink(app, "account", "communication")])
      )
    }
  }
]

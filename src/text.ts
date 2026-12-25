import { type CliText, cliText, type CliTextId } from "./_hub/cli-text.ts"

/** The names in a text's `{name}` placeholders. */
type PlaceholderIn<Text extends string> = Text extends `${string}{${infer Name}}${infer Rest}`
  ? Name | PlaceholderIn<Rest>
  : never

/** The values a text needs: one for each placeholder. */
export type TextValues<Text extends string> = Readonly<Record<PlaceholderIn<Text>, string | number>>

/** Whether a text has no placeholder, so it's shown as it is. */
export type IsPlain<Text extends string> = [PlaceholderIn<Text>] extends [never] ? true : false

/** A text whose placeholders have no values yet. It isn't a string, so showing it fails the build. */
export type Unfilled<Text extends string> = { readonly unfilled: Text }

/** A group's texts: those without placeholders as strings, the rest to go through `fillText`. */
export type Texts<Group> = {
  readonly [Key in keyof Group]: Group[Key] extends string
    ? IsPlain<Group[Key]> extends true
      ? Group[Key]
      : Unfilled<Group[Key]>
    : never
}

/**
 * One group of the synced texts.
 *
 * @param id - the group
 * @returns its texts, by key
 */
export function textsOf<Id extends CliTextId>(id: Id): Texts<CliText[Id]["texts"]> {
  return cliText[id].texts as unknown as Texts<CliText[Id]["texts"]>
}

/**
 * Fills a synced text's placeholders.
 *
 * @param text - the text, with a `{name}` for each value
 * @param values - the value of each; the build fails when one is missing
 * @returns the text to show
 */
export function fillText<const Text extends string>(
  text: Text | Unfilled<Text>,
  values: TextValues<Text>
): string {
  const given: Readonly<Record<string, string | number>> = values
  return (text as string).replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    String(given[name] ?? placeholder)
  )
}

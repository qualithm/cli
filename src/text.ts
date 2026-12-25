/** The names in a text's `{name}` placeholders. */
type PlaceholderIn<Text extends string> = Text extends `${string}{${infer Name}}${infer Rest}`
  ? Name | PlaceholderIn<Rest>
  : never

/** The values a text needs: one for each placeholder. */
export type TextValues<Text extends string> = Readonly<Record<PlaceholderIn<Text>, string | number>>

/** Whether a text has no placeholder, so it's shown as it is. */
export type IsPlain<Text extends string> = [PlaceholderIn<Text>] extends [never] ? true : false

/**
 * Fills a synced text's placeholders.
 *
 * @param text - the text, with a `{name}` for each value
 * @param values - the value of each; the build fails when one is missing
 * @returns the text to show
 */
export function fillText<const Text extends string>(text: Text, values: TextValues<Text>): string {
  const given: Readonly<Record<string, string | number>> = values
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    String(given[name] ?? placeholder)
  )
}

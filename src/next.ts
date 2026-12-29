import { table } from "./table.ts"

/**
 * The app that serves an API's pages: `app.<domain>` for an API at `api.<domain>`.
 *
 * @param baseUrl - the API's base URL
 * @returns the app's origin, or `undefined` for an API at any other address
 */
export function appOrigin(baseUrl: string): string | undefined {
  const url = new URL(baseUrl)
  return url.hostname.startsWith("api.")
    ? `${url.protocol}//app.${url.host.slice("api.".length)}`
    : undefined
}

/**
 * The app's page for one thing.
 *
 * @param app - the app's origin, if the API has one
 * @param segments - the path's segments, unescaped
 * @returns the link, or `undefined` without an app
 */
export function appLink(app: string | undefined, ...segments: string[]): string | undefined {
  return app === undefined ? undefined : `${app}/${segments.map(encodeURIComponent).join("/")}`
}

/**
 * A command to run next.
 *
 * @param words - what to type after `qualithm`
 * @returns the command
 */
export function toRun(...words: string[]): string {
  return ["qualithm", ...words].join(" ")
}

/**
 * What a result ends with: where to open it and the command to run next, set apart by a blank line.
 *
 * @param steps - each step's label with its link or command; one without a value is left out
 * @returns the lines, or nothing when no step has a value
 */
export function nextSteps(...steps: readonly (readonly [string, string | undefined])[]): string {
  const known = steps.flatMap(([label, value]) => (value === undefined ? [] : [[label, value]]))
  return known.length === 0 ? "" : `\n${table(known)}`
}

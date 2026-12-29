import { fillText, textsOf } from "./text.ts"

const texts = textsOf("messages-commands")
/**
 * Renders rows as left-aligned columns separated by two spaces, header first.
 *
 * @param rows - the header row, then one row per item
 * @returns the table, one line per row
 */
export function table(rows: readonly (readonly string[])[]): string {
  const widths: number[] = []
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, cell.length)
    })
  }
  return rows
    .map((row) =>
      row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0))).join("  ")
    )
    .map((line) => `${line}\n`)
    .join("")
}

/**
 * The line telling a person how to fetch the next page of a list.
 *
 * @param data - a list command's payload
 * @returns the hint, or nothing on the last page
 */
export function nextPage(data: unknown): string {
  const cursor =
    typeof data === "object" && data !== null
      ? (data as { nextCursor?: unknown }).nextCursor
      : undefined
  return typeof cursor === "string" && cursor !== ""
    ? `${fillText(texts["next-page"], { cursor })}\n`
    : ""
}

/**
 * The line naming the zones a list is missing items from.
 *
 * @param data - a list command's payload
 * @returns the line, or nothing for a complete list
 */
export function missingZones(data: unknown): string {
  const zones = unavailableZones(data)
  return zones.length === 0
    ? ""
    : `${fillText(texts["zones-missing"], { zones: zones.join(", ") })}\n`
}

/**
 * The zones a page names as missing from it: those the platform couldn't read.
 *
 * @param page - a list's payload
 * @returns the zones; empty for a complete page
 */
export function unavailableZones(page: unknown): string[] {
  const zones =
    typeof page === "object" && page !== null
      ? (page as { unavailableZones?: unknown }).unavailableZones
      : undefined
  return Array.isArray(zones) ? zones.map(String) : []
}

/**
 * A cell for an optional value: the value, or `-` when it's missing.
 *
 * @param value - the value
 * @returns the cell
 */
export function dash(value: string | null | undefined): string {
  return value === null || value === undefined || value === "" ? "-" : value
}

/**
 * A cell for a yes or no.
 *
 * @param value - the value
 * @returns `yes` or `no`
 */
export function yesNo(value: boolean): string {
  return value ? "yes" : "no"
}

/**
 * A cell for an optional time, as ISO 8601, or `-` when it's missing.
 *
 * @param value - the time, as a `Date` or the API's ISO 8601 string
 * @returns the cell
 */
export function when(value: Date | string | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "-"
  }
  return typeof value === "string" ? value : value.toISOString()
}

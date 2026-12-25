/**
 * Finds a legal page's text where only a link to it belongs: a released CLI keeps its wording for
 * good, so a copy would go out of date.
 *
 * `src/__tests__/legal-text.json` holds a hash of how each sentence of each page starts, never the
 * text. Write it again when the pages change:
 *
 *   bun scripts/legal-text.ts <the folder of legal pages, one .mdx file each>
 */
import { createHash } from "node:crypto"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"

/** How many words of a sentence identify it; a shorter one says too little to tell. */
export const PHRASE_WORDS = 10

/** Each page's phrase hashes, by the page's name. */
export type LegalText = Record<string, string[]>

const OUT = join(import.meta.dirname, "../src/__tests__/legal-text.json")

/** The words a reader sees, whatever the markup, line breaks or quotes around them. */
function words(text: string): string[] {
  return (
    text
      .replace(/\]\([^)\s]*\)/g, "]")
      .replace(/\\[nrt]/g, " ")
      .replace(/['’]/g, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
}

const hash = (phrase: readonly string[]): string =>
  createHash("sha256").update(phrase.join(" ")).digest("hex").slice(0, 12)

/**
 * @param page - a legal page's MDX
 * @returns the hash of the first words of each of its sentences, sorted
 */
export function sentenceHashes(page: string): string[] {
  const prose = page.replace(/^(?:import|export) .*$/gm, "")
  // A value filled in by `{…}` has no fixed text, so a sentence starts again after it.
  const sentences = prose.split(
    /\{[^}]*\}|\n\s*\n|\n\s*(?:[-*]|\d+\.|#+|\|)\s|[.;:!?](?=[\s"”)*_])/
  )
  const hashes = sentences
    .map((sentence) => words(sentence).slice(0, PHRASE_WORDS))
    .filter((phrase) => phrase.length === PHRASE_WORDS)
    .map(hash)
  return [...new Set(hashes)].sort()
}

/**
 * @param text - a file's text
 * @param legal - the pages' hashes
 * @returns the pages whose sentences the text holds, with the words that matched
 */
export function legalPagesIn(text: string, legal: LegalText): { page: string; phrase: string }[] {
  const pages = new Map(
    Object.entries(legal).flatMap(([page, hashes]) => hashes.map((value) => [value, page] as const))
  )
  const all = words(text)
  const found = new Map<string, string>()
  for (let at = 0; at + PHRASE_WORDS <= all.length; at++) {
    const phrase = all.slice(at, at + PHRASE_WORDS)
    const page = pages.get(hash(phrase))
    if (page !== undefined && !found.has(page)) {
      found.set(page, phrase.join(" "))
    }
  }
  return [...found].map(([page, phrase]) => ({ page, phrase }))
}

if (process.argv[1] === import.meta.filename) {
  const [folder] = process.argv.slice(2)
  if (folder === undefined) {
    throw new Error("usage: bun scripts/legal-text.ts <the folder of legal pages>")
  }
  const pages = readdirSync(folder)
    .filter((file) => file.endsWith(".mdx"))
    .sort()
    .map((file) => [
      basename(file, ".mdx"),
      sentenceHashes(readFileSync(join(folder, file), "utf8"))
    ])
  writeFileSync(OUT, `${JSON.stringify(Object.fromEntries(pages), null, 2)}\n`)
}

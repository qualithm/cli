import { describe, expect, it } from "vitest"

import { cliText } from "../../_hub/cli-text.ts"
import { fillText } from "../../text.ts"
import { applyManifest } from "../../tools/apply.ts"
import { TOOLS } from "../../tools/index.ts"

describe("fillText", () => {
  it("fills every placeholder, and nothing in the values", () => {
    expect(fillText("{a} of {b}, {a}", { a: "{b}", b: 2 })).toBe("{b} of 2, {b}")
    expect(fillText("as it is", {})).toBe("as it is")
  })

  it("takes the values a text names, checked at build time", () => {
    // @ts-expect-error -- b is missing
    expect(fillText("{a} of {b}", { a: 1 })).toBe("1 of {b}")
  })
})

describe("synced tool descriptions", () => {
  const tools = [...TOOLS, applyManifest]

  it("give every tool one, with no placeholder left", () => {
    for (const { name, description } of tools) {
      expect(description, name).not.toBe("")
      expect(description, name).not.toMatch(/\{\w+\}/)
    }
  })

  it("have a tool each", () => {
    const names = Object.entries(cliText)
      .filter(([group]) => group.startsWith("tools-"))
      .flatMap(([, { texts }]) => Object.keys(texts))
    expect(names.toSorted()).toEqual(tools.map(({ name }) => name).toSorted())
  })
})

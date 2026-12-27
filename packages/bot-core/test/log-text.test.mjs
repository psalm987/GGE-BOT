import { createRequire } from "node:module"
import { expect, test } from "vitest"

const require = createRequire(import.meta.url)
const { joinParts, partText } = require("../logText.js")

test.each([
    [["Asked the alliance for help", "with healing in the castle at kingdom and id", "0", "1793501"], "Asked the alliance for help with healing in the castle at kingdom and id 0 1793501"],
    [["The wait in seconds: ", "ATTACK_SCREEN_REFUSED", "30", " \u00b7 ", "Fortress"], "The wait in seconds: ATTACK_SCREEN_REFUSED 30 \u00b7 Fortress"],
    [["Attacking ", "C", "12", " ", "620", ":", "590"], "Attacking C12 620:590"],
    [["\u0637\u064f\u0644\u0628\u062a", "", "5"], "\u0637\u064f\u0644\u0628\u062a 5"],
    [[], ""],
])("%j", (parts, text) => {
    expect(joinParts(parts)).toBe(text)
})

test("a part with values is its sentence with them filled in, in the form its count needs", () => {
    const texts = { short: "Not enough for {{tool}}.", list_one: "{{count}} castle", list_other: "{{count}} castles" }
    const translate = key => texts[key] ?? key
    const text = part => partText(part, translate)
    expect(text({ key: "short", params: { tool: "Ladder" } })).toBe("Not enough for Ladder.")
    expect([1, 3].map(count => text({ key: "list", params: { count } }))).toEqual(["1 castle", "3 castles"])
    expect([text("short"), text("unknown"), text(12)]).toEqual(["Not enough for {{tool}}.", "unknown", "12"])
})

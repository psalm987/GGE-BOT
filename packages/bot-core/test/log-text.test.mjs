import { createRequire } from "node:module"
import { expect, test } from "vitest"

const require = createRequire(import.meta.url)
const { joinParts } = require("../logText.js")

test.each([
    [["Asked the alliance for help", "with healing in the castle at kingdom and id", "0", "1793501"], "Asked the alliance for help with healing in the castle at kingdom and id 0 1793501"],
    [["The wait in seconds: ", "ATTACK_SCREEN_REFUSED", "30", " \u00b7 ", "Fortress"], "The wait in seconds: ATTACK_SCREEN_REFUSED 30 \u00b7 Fortress"],
    [["Attacking ", "C", "12", " ", "620", ":", "590"], "Attacking C12 620:590"],
    [["\u0637\u064f\u0644\u0628\u062a", "", "5"], "\u0637\u064f\u0644\u0628\u062a 5"],
    [[], ""],
])("%j", (parts, text) => {
    expect(joinParts(parts)).toBe(text)
})

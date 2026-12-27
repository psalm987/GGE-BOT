import { expect, test } from "vitest"
import { createLogRenderer, logTag } from "../src/log-render.ts"

test("the tag is the script name between the brackets", () => {
    expect(logTag(["[12:00] ", "[", "attackNomads", "] ", "started"])).toBe("attackNomads")
    expect(logTag(["[12:00] ", "[", "ggeBot", "] "])).toBe("ggeBot")
})

test("a line's reason is a whole English sentence, with a castle's name as the player wrote it", () => {
    const render = createLogRenderer()
    expect(render(["[12:00] ", "[", "attackRift", "] ", { key: "statusTowersNoTroops", params: { castle: "Rock & Roll's" } }]))
        .toBe("[12:00] [Attack Rift Raid] Rock & Roll's has too few troops for an attack. Waiting for troops to come home.")
    expect(render([{ key: "statusCommanderMapOn", params: { count: 1 } }])).toBe("The commander map is on, with 1 commander assigned.")
})

test.each([
    ["a short array", ["[12:00] ", "["]],
    ["an empty array", []],
    ["no opening bracket", ["[12:00] ", "(", "attackNomads", "] "]],
    ["a tag that is not a string", ["[12:00] ", "[", 7, "] "]],
    ["an empty tag", ["[12:00] ", "[", "", "] "]],
    ["a string", "[12:00] [attackNomads]"],
    ["null", null],
    ["an object", { 1: "[", 2: "attackNomads" }],
])("no tag for %s", (_, parts) => {
    expect(logTag(parts)).toBeNull()
})

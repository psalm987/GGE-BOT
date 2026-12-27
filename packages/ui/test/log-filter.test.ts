import { describe, expect, test } from "vitest"
import { renderParts } from "../src/i18n/boot.ts"
import { NO_FILTERS, activeFilters, facetsOf, filterLines, formatForDownload, messageParts, rangeBounds, tagHue, type TerminalLine } from "../src/log-filter.ts"

const at = (h: number, m: number, s: number) => new Date(2026, 10, 17, h, m, s)
const mngLog = (plugin: string, ...rest: (string | number)[]) => ["[08:17] ", "[", plugin, "] ", ...rest]

const lines: TerminalLine[] = [
    { id: 5, ts: at(8, 20, 15), level: 2, message: "", parts: mngLog("ggeBot", "closedReason", "timedOut"), plugin: "ggeBot", accountId: "b" },
    { id: 4, ts: at(8, 19, 10), level: 0, message: "", parts: mngLog("feast", "consumed", 120), plugin: "feast", accountId: "a" },
    { id: 3, ts: at(8, 18, 4), level: 1, message: "", parts: mngLog("loginBonus", "loginBonusNoReply"), plugin: "loginBonus", accountId: "a" },
    { id: 2, ts: at(8, 17, 33), level: 0, message: "Max attacks reached", parts: ["Max attacks reached"], plugin: null, accountId: "b" },
    { id: 1, ts: at(8, 17, 32), level: 0, message: "Logged in", parts: null, plugin: null, accountId: "a" },
]

const polish: Record<string, string> = {
    closedReason: "Zamknięto z powodu: ",
    timedOut: " przekroczono czas",
    consumed: "Zużyto ",
    loginBonusNoReply: "Gra nie odpowiedziała na bonus",
}
const inPolish = (line: TerminalLine) => renderParts((key, { defaultValue }) => polish[key] ?? defaultValue, messageParts(line))
const ids = (found: TerminalLine[]) => found.map(line => line.id)

test("words and numbers of neighbouring parts don't run together", () => {
    const text = (...parts: (string | number)[]) => renderParts((_key, { defaultValue }) => defaultValue, parts)
    expect(text("Asked for help", "in the castle", 0, 1793501)).toBe("Asked for help in the castle 0 1793501")
    expect(text("Attacking ", "C", 12, " ", 620, ":", 590)).toBe("Attacking C12 620:590")
    expect(text("Refused: ", "TIMED_OUT", "", 30)).toBe("Refused: TIMED_OUT 30")
})

test("a part with values is its sentence with them filled in", () => {
    const seen: unknown[] = []
    const t = (key: string, options: Record<string, unknown>) => (seen.push([key, options]), `<${key}>`)
    expect(renderParts(t, ["botIdle", " ", "toolsmith", ": ", { key: "statusToolsmithNoResources", params: { tool: "Ladder" } }])).toBe("<botIdle>< ><toolsmith><: ><statusToolsmithNoResources>")
    expect(seen.at(-1)).toEqual(["statusToolsmithNoResources", { tool: "Ladder", ns: "bot", defaultValue: "statusToolsmithNoResources" }])
})

describe("time range", () => {
    const now = at(9, 0, 0)

    test("a preset reaches back from now with the newest end open; a custom range is its two moments; none is no bounds", () => {
        expect(rangeBounds(null, now)).toEqual({})
        expect(rangeBounds({ preset: "1h" }, now)).toEqual({ from: at(8, 0, 0) })
        expect(rangeBounds({ preset: "7d" }, now)).toEqual({ from: new Date(2026, 10, 10, 9, 0, 0) })
        expect(rangeBounds({ from: at(8, 18, 0), to: at(8, 19, 30) }, now)).toEqual({ from: at(8, 18, 0), to: at(8, 19, 30) })
    })

    test("lines outside a custom range drop, and both ends are kept", () => {
        expect(ids(filterLines(lines, { ...NO_FILTERS, range: { from: at(8, 18, 4), to: at(8, 19, 10) } }, inPolish))).toEqual([4, 3])
        expect(ids(filterLines(lines, { ...NO_FILTERS, range: { from: at(8, 17, 33), to: at(8, 17, 33) } }, inPolish))).toEqual([2])
    })

    test("a preset drops what is older than the bounds it was given, and a line newer than them stays", () => {
        expect(ids(filterLines(lines, { ...NO_FILTERS, range: { preset: "1h" } }, inPolish, { from: at(8, 19, 0) }))).toEqual([5, 4])
        expect(ids(filterLines(lines, { ...NO_FILTERS, range: { preset: "1h" } }, inPolish, rangeBounds({ preset: "1h" }, at(9, 17, 40))))).toEqual([5, 4, 3])
    })

    test("the range narrows together with the other filters and counts as one active filter", () => {
        const range = { from: at(8, 17, 0), to: at(8, 19, 0) }
        expect(ids(filterLines(lines, { ...NO_FILTERS, accountIds: ["a"], range }, inPolish))).toEqual([3, 1])
        expect(activeFilters({ ...NO_FILTERS, range })).toBe(1)
        expect(activeFilters({ ...NO_FILTERS, levels: [2], range: { preset: "6h" } })).toBe(2)
    })
})

describe("filterLines", () => {
    test("no filters keeps every line in order", () => {
        expect(ids(filterLines(lines, NO_FILTERS, inPolish))).toEqual([5, 4, 3, 2, 1])
    })

    test("text matches the translated text the viewer reads, ignoring case, and not the English it was stored in", () => {
        expect(ids(filterLines(lines, { ...NO_FILTERS, q: "ZUŻYTO" }, inPolish))).toEqual([4])
        expect(ids(filterLines(lines, { ...NO_FILTERS, q: "consumed" }, inPolish))).toEqual([])
        expect(ids(filterLines(lines, { ...NO_FILTERS, q: "  max attacks " }, inPolish))).toEqual([2])
    })

    test("text also matches the tag, which the message itself leaves out", () => {
        expect(ids(filterLines(lines, { ...NO_FILTERS, q: "loginbonus" }, inPolish))).toEqual([3])
        expect(ids(filterLines(lines, { ...NO_FILTERS, q: "ggebot" }, inPolish))).toEqual([5])
    })

    test("levels, tags and accounts each narrow the list, and together they all apply", () => {
        expect(ids(filterLines(lines, { ...NO_FILTERS, levels: [1, 2] }, inPolish))).toEqual([5, 3])
        expect(ids(filterLines(lines, { ...NO_FILTERS, plugins: ["feast", "loginBonus"] }, inPolish))).toEqual([4, 3])
        expect(ids(filterLines(lines, { ...NO_FILTERS, accountIds: ["b"] }, inPolish))).toEqual([5, 2])
        expect(ids(filterLines(lines, { ...NO_FILTERS, q: "gra", levels: [1], plugins: ["loginBonus"], accountIds: ["a"] }, inPolish))).toEqual([3])
        expect(ids(filterLines(lines, { ...NO_FILTERS, levels: [0], accountIds: ["b"], plugins: ["feast"] }, inPolish))).toEqual([])
    })

    test("a line the game said not now to is a level of its own", () => {
        const later = { ...lines[3]!, id: 6, level: 3 }
        expect(ids(filterLines([later, ...lines], { ...NO_FILTERS, levels: [3] }, inPolish))).toEqual([6])
        expect(ids(filterLines([later, ...lines], { ...NO_FILTERS, levels: [2, 3] }, inPolish))).toEqual([6, 5])
        expect(formatForDownload([later], { renderText: () => "x" })).toContain(" LATER ")
    })

    test("a tag filter never matches an untagged line", () => {
        expect(filterLines(lines, { ...NO_FILTERS, plugins: ["null"] }, inPolish)).toEqual([])
    })
})

test("activeFilters counts every value, and blank text is no filter", () => {
    expect(activeFilters(NO_FILTERS)).toBe(0)
    expect(activeFilters({ ...NO_FILTERS, q: "   " })).toBe(0)
    expect(activeFilters({ q: "x", levels: [2], plugins: ["feast", "ggeBot"], accountIds: ["a"], range: { preset: "1h" } })).toBe(6)
})

describe("messageParts", () => {
    test("drops the time and the tag from a line in the bot's shape", () => {
        expect(messageParts(lines[1]!)).toEqual(["consumed", 120])
    })
    test("keeps every part of a line in another shape", () => {
        expect(messageParts(lines[3]!)).toEqual(["Max attacks reached"])
        expect(messageParts({ parts: ["[08:17] ", "(", "x"], message: "" })).toEqual(["[08:17] ", "(", "x"])
    })
    test("falls back to the stored message when there are no parts", () => {
        expect(messageParts(lines[4]!)).toEqual(["Logged in"])
    })
})

test("facetsOf counts tags and levels in the API's facet shape", () => {
    expect(facetsOf(lines)).toEqual({
        total: 5,
        plugins: [{ key: "feast", count: 1 }, { key: "ggeBot", count: 1 }, { key: "loginBonus", count: 1 }],
        levels: [{ level: 0, count: 3 }, { level: 1, count: 1 }, { level: 2, count: 1 }],
    })
})

test("tagHue is stable and spreads tags over the eight colours", () => {
    expect(tagHue("attackNomads")).toBe(tagHue("attackNomads"))
    const keys = ["attackNomads", "attackBarronsGreatEmpire", "feast", "loginBonus", "taxCollector", "helpRequests", "ggeBot", "barracks", "toolsmith"]
    const hues = keys.map(tagHue)
    expect(hues.every(hue => Number.isInteger(hue) && hue >= 0 && hue < 8)).toBe(true)
    expect(new Set(hues).size).toBeGreaterThanOrEqual(5)
})

describe("formatForDownload", () => {
    const names: Record<string, string> = { a: "Ironhold" }

    test("writes the lines oldest first, with date, time, level, tag, account and the translated text", () => {
        const text = formatForDownload(lines.slice(0, 3), { renderText: inPolish, accountName: id => names[id] })
        expect(text.split("\n")).toEqual([
            "2026-11-17 08:18:04 WARN  [loginBonus] Ironhold: Gra nie odpowiedziała na bonus",
            "2026-11-17 08:19:10 INFO  [feast] Ironhold: Zużyto 120",
            "2026-11-17 08:20:15 ERROR [ggeBot] b: Zamknięto z powodu:  przekroczono czas",
            "",
        ])
    })

    test("leaves out the tag of an untagged line, and the account when no names are given", () => {
        expect(formatForDownload([lines[4]!], { renderText: inPolish })).toBe("2026-11-17 08:17:32 INFO  Logged in\n")
    })

    test("only the lines it is given end up in the file", () => {
        const filtered = filterLines(lines, { ...NO_FILTERS, levels: [2] }, inPolish)
        expect(formatForDownload(filtered, { renderText: inPolish }).trim().split("\n")).toHaveLength(1)
    })
})

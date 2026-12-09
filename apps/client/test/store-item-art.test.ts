import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { ICON_IDS } from "@gge/contracts"
import { FRAMES, frameOf, itemArt, type ArtInput } from "../src/store/item-art.ts"
import fixture from "../../../packages/bot-core/test/fixtures/protocol/shops-20261209.json"

const require = createRequire(import.meta.url)
const { SHOPS } = require("../../../packages/bot-core/shopTable.js") as { SHOPS: Record<string, { tabs: { id: string; seen?: number[]; currency?: string }[] }> }

const packagesIn = (value: unknown): number[] =>
    Array.isArray(value) ? value.flatMap(packagesIn)
        : value && typeof value === "object" ? Object.entries(value).flatMap(([key, inner]) => key === "PID" && typeof inner === "number" ? [inner] : packagesIn(inner))
            : []

const input = (patch: Partial<ArtInput>): ArtInput => ({ pid: 1, price: 100, shop: "blacksmith", tab: "gold", currency: "goldToken", ...patch })

describe("the glyph of every package the app can show today", () => {
    const captured = [...new Set(packagesIn(fixture))]
    const tabbed = Object.entries(SHOPS).flatMap(([shop, { tabs }]) => tabs.flatMap(tab => (tab.seen ?? []).map(pid => ({ pid, shop, tab: tab.id, currency: tab.currency ?? null }))))

    test("the captured fixture names at least one package", () => expect(captured.length).toBeGreaterThan(0))

    test("every package of the captured shop fixture has a glyph of its own", () => {
        for (const pid of captured) expect(itemArt(input({ pid })), `package ${pid}`).toMatchObject({ by: "package" })
    })

    test("every package the shop table lists has a glyph that is not the fallback", () => {
        expect(tabbed.length).toBeGreaterThan(0)
        for (const { pid, shop, tab, currency } of tabbed) expect(itemArt(input({ pid, shop: shop as ArtInput["shop"], tab, currency })).by, `package ${pid}`).not.toBe("fallback")
    })

    test("every glyph the table can pick is one the app draws", () => {
        const names = ["sundial", "bell", "offering", "silver", "ducat", "token", "gold", "chest", "barrel", "ladder", "flask", "gun", "vip", "ticket", "wyrm", "samurai", "diamond", "ruby", "tool", "armour", "soldier", "tower", "fountain", "ballista", "banner"]
        for (const name of names) expect(ICON_IDS, name).toContain(itemArt(input({ pid: 999_999, name: `A ${name}` })).icon)
        for (const tab of ["gold", "blacksmithTokens"]) expect(ICON_IDS).toContain(itemArt(input({ pid: 999_999, tab })).icon)
    })
})

describe("siege tools and banners get their own glyph, not the tab's coin", () => {
    test("Ballista and a banner on the gold tab", () => {
        expect(itemArt(input({ pid: 999_998, name: "Ballista", tab: "gold" }))).toMatchObject({ icon: "ballista", by: "name" })
        expect(itemArt(input({ pid: 999_997, name: "Banner of the demon slayers", tab: "gold" }))).toMatchObject({ icon: "flying-flag", by: "name" })
    })
})

describe("the rules run in order", () => {
    test("an exact package beats the words in its name", () => {
        expect(itemArt(input({ pid: 3021, name: "Barrel of Ladders" })).by).toBe("package")
    })
    test("a word in the name beats the tab's kind", () => {
        expect(itemArt(input({ pid: 5, name: "Golden Sundial", tab: "gold" }))).toMatchObject({ icon: "sundial", by: "name" })
    })
    test("a word counts as a whole word, so Isabella is no bell", () => {
        expect(itemArt(input({ pid: 5, name: "Isabella", tab: "gold" })).icon).toBe("two-coins")
    })
    test("a package with no name takes its tab's kind, and a tab the page knows nothing of takes the fallback", () => {
        expect(itemArt(input({ pid: 5, shop: "armourer", tab: "coins" }))).toMatchObject({ icon: "hammer-nails", by: "kind" })
        expect(itemArt(input({ pid: 5, shop: "armourer", tab: "elsewhere" }))).toMatchObject({ icon: "shopping-cart", by: "fallback" })
    })
})

describe("the frame follows the price and the kind", () => {
    test("a dearer package earns a higher frame, in every currency", () => {
        const order = [500, 5_000, 50_000, 500_000].map(price => FRAMES.indexOf(frameOf(price, "coins", undefined)))
        expect(order).toEqual([0, 1, 2, 3])
        expect(frameOf(10, "rubies", undefined)).toBe("common")
        expect(frameOf(1_000, "rubies", undefined)).toBe("epic")
    })
    test("a package that holds a surprise is one frame higher, up to legendary", () => {
        expect(frameOf(500, "coins", "lootBox")).toBe("rare")
        expect(frameOf(500_000, "coins", "lootBox")).toBe("legendary")
        expect(frameOf(500, "coins", "tool")).toBe("common")
    })
})

describe("the Store's art is original", () => {
    const folder = join(import.meta.dirname, "../src/store")
    const sources = readdirSync(folder).filter(file => /\.(tsx?|css)$/.test(file)).map(file => [file, readFileSync(join(folder, file), "utf8")] as const)

    test("no file of the Store names an address or a Goodgame host", () => {
        expect(sources.length).toBeGreaterThan(5)
        for (const [file, text] of sources) {
            expect(text, file).not.toMatch(/https?:\/\//)
            expect(text, file).not.toMatch(/goodgame|goodgamestudios|empire-html5|empirefourkingdoms|ggs-static/i)
            expect(text, file).not.toMatch(/url\(/)
        }
    })
})
